/* global chrome */
"use strict";

// 面板挂载根：独立 popup 用 document；页面内悬浮面板通过全局 __WXREAD_PANEL_ROOT__ 指到 Shadow DOM 根
const PANEL_ROOT = (typeof globalThis !== "undefined" && globalThis.__WXREAD_PANEL_ROOT__) || document;
const $ = (id) => PANEL_ROOT.getElementById(id);

const MIN_COMPARE = 2; // 至少 2 次开始比对；不设强制上限，可一直累积

// 项目运行时会自动刷新 wr_skey（先调刷新接口换新的再阅读），所以它变动属正常
const EXPECTED_COOKIES = new Set(["wr_skey"]);
// 可能随页面 / 请求体变化的头：变动不影响使用
const NOTE_HEADERS = new Set(["content-length", "referer"]);
// 浏览器 / 网关自动附加或追踪用的头：本身逐次随机，与抓包结果是否可用无关
const NOISE_HEADERS = new Set([
  "baggage",
  "sentry-trace",
  "traceparent",
  "tracestate",
  "x-wrpa-0",
  "x-trace-id",
  "x-request-id",
]);

let state = { capturing: false, captures: [] };
let revealValues = false;
let toastTimer = null;
let lastSignature = "";
// 获取流程全部成功后的绿色提示条：停留约 1.5 秒自动收起
const AUTO_BAR_DONE_MS = 1500;
let autoBarHideTimer = null;
let autoBarDismissedKey = "";

/* ---------- 与后台通信 ---------- */

function send(type, extra) {
  const msg = Object.assign({ type }, extra || {});
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(msg, (res) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          resolve(null);
          return;
        }
        resolve(res || null);
      });
    } catch (e) {
      resolve(null);
    }
  });
}

async function refresh(force) {
  const res = await send("getState");
  if (!res || !Array.isArray(res.captures)) return;
  const sig = JSON.stringify(res);
  state = res;
  if (force || sig !== lastSignature) {
    lastSignature = sig;
    render();
  }
}

/* ---------- Cookie 兜底：在扩展页面里读取后交给后台 ---------- */
// Safari 18+ 后台调用 cookies.getAll({url}) 常返回空数组；扩展页面里一般能读到全量（含 HttpOnly）。

function popupCalls(fnName, details, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      clearTimeout(t);
      resolve(v == null ? null : v);
    };
    const t = setTimeout(() => finish(null), timeoutMs || 800);
    try {
      if (!chrome.cookies || typeof chrome.cookies[fnName] !== "function") {
        finish(null);
        return;
      }
      const cb = (res) => {
        if (chrome.runtime && chrome.runtime.lastError) finish(null);
        else finish(res);
      };
      const maybe =
        fnName === "getAllCookieStores"
          ? chrome.cookies[fnName](cb)
          : details === undefined
            ? chrome.cookies[fnName](cb)
            : chrome.cookies[fnName](details, cb);
      if (maybe && typeof maybe.then === "function") {
        maybe.then(finish).catch(() => finish(null));
      }
    } catch (e) {
      finish(null);
    }
  });
}

async function syncCookies() {
  try {
    if (!chrome.cookies || !chrome.cookies.getAll) return 0;
    const READ = "https://weread.qq.com/web/book/read";
    const map = new Map();
    const put = (list) => {
      for (const c of list || []) {
        if (c && c.name && (!c.domain || String(c.domain).indexOf("weread.qq.com") !== -1)) {
          map.set(String(c.name), {
            name: String(c.name),
            value: c.value == null ? "" : String(c.value),
            domain: String(c.domain || ""),
          });
        }
      }
    };
    const hasLogin = () => map.has("wr_vid") && map.has("wr_rt");

    const stores = (await popupCalls("getAllCookieStores", undefined)) || [];
    const ids = [null];
    for (const st of stores) if (st && st.id != null) ids.push(st.id);

    for (const id of ids) {
      for (const url of [READ, "https://weread.qq.com/"]) {
        if (hasLogin()) break;
        const d = { url };
        if (id != null) d.storeId = id;
        put(await popupCalls("getAll", d));
      }
      if (hasLogin()) break;
      const byDomain = { domain: "weread.qq.com" };
      if (id != null) byDomain.storeId = id;
      put(await popupCalls("getAll", byDomain));
    }
    for (const name of ["wr_vid", "wr_rt", "wr_skey"]) {
      if (map.has(name)) continue;
      for (const id of ids) {
        const d = { name: name, url: READ };
        if (id != null) d.storeId = id;
        const c = await popupCalls("get", d);
        if (c && c.name) {
          put([c]);
          break;
        }
      }
    }
    if (!map.size) return 0;
    const cookies = [];
    map.forEach((v) => cookies.push(v));
    await send("cookieJar", { cookies });
    return cookies.length;
  } catch (e) {
    return 0;
  }
}

/* ---------- 通用 ---------- */

function mask(v) {
  const s = String(v == null ? "" : v);
  if (s.length <= 4) return "••••";
  return s.slice(0, 2) + "••••••" + s.slice(-2);
}

function lowerKeys(obj) {
  const out = {};
  for (const k of Object.keys(obj || {})) out[k.toLowerCase()] = obj[k];
  return out;
}

function showToast(text, isError) {
  const el = $("toast");
  el.textContent = text;
  el.classList.toggle("is-error", !!isError);
  el.classList.add("show");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2400);
}

// 把所有捕获的 headers / cookies 键名统一转小写（每次渲染只算一次）
function normalizeCaptures(captures) {
  return captures.map((c) => ({
    headers: lowerKeys(c.parsed && c.parsed.headers),
    cookies: lowerKeys(c.parsed && c.parsed.cookies),
  }));
}

// 逐字段收集：以所有字段名的并集为准，每项给出各次的值与状态
function collectFields(parsed, group) {
  const keySet = new Set();
  parsed.forEach((p) => Object.keys(p[group]).forEach((k) => keySet.add(k)));

  const fields = [];
  for (const key of Array.from(keySet).sort((a, b) => a.localeCompare(b))) {
    const values = parsed.map((p) => (key in p[group] ? p[group][key] : undefined));
    const allSame = values.every((v) => v === values[0]);
    let status; // same | ignored | bad
    let note = "";
    if (allSame) {
      status = "same";
    } else if (group === "cookies") {
      if (EXPECTED_COOKIES.has(key)) {
        status = "ignored";
        note = "预期变动";
      } else {
        status = "bad";
        note = "不一致";
      }
    } else {
      if (NOISE_HEADERS.has(key)) {
        status = "ignored";
        note = "随机头·忽略";
      } else if (NOTE_HEADERS.has(key)) {
        status = "ignored";
        note = "随页面·忽略";
      } else {
        status = "bad";
        note = "不一致";
      }
    }
    fields.push({ key, values, status, note });
  }
  return fields;
}

/* ---------- 渲染 ---------- */

function makeGroupHead(title, countText) {
  const head = document.createElement("div");
  head.className = "group-head is-focus";
  const label = document.createElement("span");
  label.textContent = title;
  const count = document.createElement("span");
  count.className = "gcount";
  count.textContent = countText;
  head.append(label, count);
  return head;
}

function makeGroup(title, fields) {
  const box = document.createElement("div");
  box.className = "field-group";

  let sameN = 0;
  let badN = 0;
  for (const f of fields) {
    if (f.status === "same") sameN++;
    else if (f.status === "bad") badN++;
  }
  box.appendChild(makeGroupHead(title, sameN + " 一致" + (badN ? " · " + badN + " 不一致" : "")));

  for (const f of fields) {
    const row = document.createElement("div");
    row.className = "field-row s-" + f.status;

    const k = document.createElement("span");
    k.className = "fk";
    k.textContent = f.key;

    // 一致的字段只显示一个值；变动/不一致的字段才列出各次的值（去重）
    const shown = f.status === "same"
      ? [f.values[0]]
      : f.values.filter((val, i, arr) => arr.indexOf(val) === i);
    const renderVal = (val) => (val === undefined ? "（缺失）" : revealValues ? String(val) : mask(val));
    const rawVal = (val) => (val === undefined ? "（缺失）" : String(val));
    const v = document.createElement("span");
    v.className = "fv";
    v.textContent = shown.map(renderVal).join(" → ");
    v.title = shown.map(rawVal).join(" → ");

    const tag = document.createElement("span");
    tag.className = "ftag";
    tag.textContent =
      f.status === "same" ? "一致" : f.status === "bad" ? "不一致" : f.note;

    row.append(k, v, tag);
    box.appendChild(row);
  }
  return box;
}

// 待机占位字段表：未捕获时第一列先列出全部字段名，第二列用 10 个 * 占位，第三列用淡色「待获取」占位
const PLACEHOLDER_COOKIES = [
  "ptcz", "qlogin_uid", "rk", "wr_avatar", "wr_fp", "wr_gender", "wr_gid",
  "wr_localvid", "wr_name", "wr_ql", "wr_rt", "wr_skey", "wr_vid",
];
const PLACEHOLDER_HEADERS = [
  "accept", "accept-encoding", "accept-language", "baggage", "content-type", "dnt",
  "origin", "referer", "sec-ch-ua", "sec-ch-ua-mobile", "sec-ch-ua-platform",
  "sec-fetch-dest", "sec-fetch-mode", "sec-fetch-site", "user-agent", "x-wrpa-0",
];

// 占位星号串：固定 10 个 *
const PLACEHOLDER_STARS = "*".repeat(10);

// 待机占位分组：Cookies / Headers 常驻，字段名全列出，值列 10 个星号，第三列淡色「待获取」
function makePlaceholderGroup(title, keys) {
  const box = document.createElement("div");
  box.className = "field-group";
  box.appendChild(makeGroupHead(title, ""));

  for (const key of keys) {
    const row = document.createElement("div");
    row.className = "field-row placeholder";
    const k = document.createElement("span");
    k.className = "fk";
    k.textContent = key;
    const v = document.createElement("span");
    v.className = "fv";
    v.textContent = PLACEHOLDER_STARS;
    const t = document.createElement("span");
    t.className = "ftag";
    t.textContent = "待获取";
    t.setAttribute("aria-hidden", "true");
    row.append(k, v, t);
    box.appendChild(row);
  }
  return box;
}

function renderCompare(captures) {
  const card = $("compareCard");
  const head = $("compareHead");
  card.classList.remove("hidden");
  head.classList.remove("hidden");

  const badge = $("conclusionBadge");
  const countInline = $("conclusionText");
  const revealBtn = $("btnReveal");
  const groups = $("fieldGroups");
  groups.replaceChildren();

  // 无捕获：显示 Cookies / Headers 框架，字段用 * 占位
  if (!captures.length) {
    countInline.classList.add("hidden");
    revealBtn.classList.add("hidden");
    badge.className = "badge";
    badge.textContent = "等待捕获";
    groups.appendChild(makePlaceholderGroup("Cookies", PLACEHOLDER_COOKIES));
    groups.appendChild(makePlaceholderGroup("Headers", PLACEHOLDER_HEADERS));
    $("warningList").classList.add("hidden");
    return;
  }

  const parsed = normalizeCaptures(captures);
  const cookieFields = collectFields(parsed, "cookies");
  const headerFields = collectFields(parsed, "headers");
  const formatOk = cookieFields.length > 0 && cookieFields.every((f) => f.values.every((v) => v !== undefined && v !== ""));
  const bad = [].concat(
    cookieFields.filter((f) => f.status === "bad"),
    headerFields.filter((f) => f.status === "bad")
  );

  // 单引号等格式警告 + 关键 Cookie 缺失判断
  const warnings = [];
  for (const c of captures) {
    for (const w of c.warnings || []) {
      if (warnings.indexOf(w) === -1) warnings.push(w);
    }
  }
  const authMissing = warnings.some((w) => w.indexOf("缺少 wr_vid") === 0);

  countInline.classList.remove("hidden");
  countInline.textContent = captures.length + " 次捕获";

  if (captures.length < MIN_COMPARE) {
    badge.className = "badge";
    badge.textContent = "捕获 " + captures.length + " 次";
  } else if (!formatOk) {
    badge.className = "badge bad";
    badge.textContent = "格式异常";
  } else if (authMissing) {
    badge.className = "badge bad";
    badge.textContent = "Cookie 不完整";
  } else if (bad.length) {
    badge.className = "badge warn";
    badge.textContent = bad.length + " 项需确认";
  } else {
    badge.className = "badge ok";
    badge.textContent = "可用";
  }

  revealBtn.classList.toggle("hidden", captures.length < MIN_COMPARE);
  revealBtn.textContent = revealValues ? "隐藏明文" : "显示明文";

  // 第一次捕获即填入真实字段
  groups.appendChild(makeGroup("Cookies", cookieFields));
  groups.appendChild(makeGroup("Headers", headerFields));

  // 单引号等格式警告
  const warnBox = $("warningList");
  warnBox.replaceChildren();
  if (warnings.length) {
    warnBox.classList.remove("hidden");
    for (const w of warnings) {
      const line = document.createElement("div");
      line.textContent = "⚠ " + w;
      warnBox.appendChild(line);
    }
  } else {
    warnBox.classList.add("hidden");
  }
}

function render() {
  const { capturing, captures } = state;
  const auto = state.auto;

  const nextState = capturing ? "listening" : "idle";
  $("btnToggle").dataset.state = nextState;
  $("lampStatus").dataset.state = nextState;

  // 自动依次跳转进度条：进行中显示进度；全部成功的绿色提示条约 1.5 秒后自动收起
  // （等待超时的红色提示保留，便于排查）
  const autoBar = $("autoBar");
  const autoRunning = !!(auto && !auto.done && capturing);
  const successDone = !!(auto && auto.done && !auto.error);
  const doneKey = successDone ? String(auto.runId || auto.label || "") : "";
  if (successDone && doneKey && autoBarDismissedKey !== doneKey) {
    clearTimeout(autoBarHideTimer);
    autoBarHideTimer = setTimeout(() => {
      autoBarHideTimer = null;
      autoBarDismissedKey = doneKey;
      autoBar.classList.add("hidden");
      autoBar.classList.remove("is-done", "is-error");
    }, AUTO_BAR_DONE_MS);
  }
  let showBar = !!(auto && (autoRunning || auto.done));
  if (successDone && autoBarDismissedKey === doneKey) showBar = false;
  autoBar.classList.toggle("hidden", !showBar);
  autoBar.classList.toggle("is-done", showBar && successDone);
  autoBar.classList.toggle("is-error", showBar && !!(auto && auto.error));
  if (showBar) autoBar.textContent = auto.label || "";

  $("btnAuto").disabled = autoRunning;

  $("btnCopy").disabled = captures.length === 0;

  renderCompare(captures);
}

/* ---------- 事件 ---------- */

$("btnToggle").addEventListener("click", async () => {
  if (state.capturing) {
    await send("stop");
    revealValues = false;
  } else {
    await syncCookies();
    await send("start");
  }
  await refresh(true);
});

async function copyText(text, tip) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(tip);
  } catch (e) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
      showToast(tip);
    } catch (err) {
      showToast("复制失败，请重试", true);
    }
    ta.remove();
  }
}

$("btnCopy").addEventListener("click", async () => {
  const last = state.captures[state.captures.length - 1];
  if (!last) return;
  await copyText(last.bash, "已复制完整 Bash（含 Cookie）");
});

$("btnOpenWeread").addEventListener("click", () => {
  const url = "https://weread.qq.com/web/shelf";
  try {
    chrome.tabs.create({ url });
  } catch (e) {
    window.open(url, "_blank");
  }
});

$("btnAuto").addEventListener("click", async () => {
  // 获取：依次跳转 3 个阅读页，每页检测到成功捕获（succ=1 且带 synckey）后自动跳下一个
  await syncCookies();
  await send("startAuto");
  await refresh(true);
});

$("btnReveal").addEventListener("click", () => {
  revealValues = !revealValues;
  render();
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "stateChanged") refresh();
});

refresh(true);
syncCookies();
setInterval(() => refresh(), 2000);
