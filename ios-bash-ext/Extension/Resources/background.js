/* global WxreadBashParser, chrome */
/*
 * 后台 service worker（iOS Safari 扩展版）
 * - 优先使用 chrome.webRequest 捕获真实请求（iOS 18.4+ 支持完整 webRequest）；
 * - 若 webRequest 不可用（iOS 18.0 ~ 18.3），改用 page-hook 上报的请求信息，
 *   Cookie 由 chrome.cookies 读取（iOS 18+ 可读 HttpOnly 的 wr_vid / wr_rt / wr_skey）；
 * - 自动三页流程：每页捕获成功（succ==1 且带 synckey）后把下一跳地址返回给 content，
 *   由页面内跳转，避免依赖后台定时器。
 */
importScripts("parser.js");

const READ_URL = "https://weread.qq.com/web/book/read";
const READ_URL_FILTER = READ_URL + "*";
const HARD_MAX = 100; // 安全上限，正常不会触及
const PENDING_TTL_MS = 30000;
const STORAGE_KEY = "wxreadExtState";

// 依次自动跳转的 3 个阅读页：每页成功捕获 1 次（succ==1 且带 synckey）后跳下一个
const READER_PAGES = [
  "https://weread.qq.com/web/reader/abc326b07192f440abcfa9ekec532f2027fec5decca5182",
  "https://weread.qq.com/web/reader/abc326b07192f440abcfa9ek1d7328e029a1d7f7abc1af1",
  "https://weread.qq.com/web/reader/abc326b07192f440abcfa9ek28932e702ea289dff076d2f",
];
const PAGE_WAIT_MS = 45000; // 单页最多等这么久，超时结束本次流程
const AUTO_CHECK_MS = 1000;

const DEFAULT_STATE = {
  capturing: false,
  // App「获取链接设置」里自定义的 3 个阅读页链接（留空的位置退回 READER_PAGES 对应默认值）
  customUrls: [],
  pending: [],
  captures: [],
  // 弹出面板（扩展页面）里读到的 Cookie，后台 cookies 接口拿不到 HttpOnly 时兜底
  jar: [],
  // 自动依次跳转流程：{ runId, urls, index, tabId, phase, deadline, error, done, lastReopenAt }
  auto: null,
};

let cachedState = null;

function storageArea() {
  try {
    if (chrome.storage && chrome.storage.session) return chrome.storage.session;
    if (chrome.storage && chrome.storage.local) return chrome.storage.local;
  } catch (e) {}
  return null;
}

async function getState() {
  if (cachedState) return cachedState;
  try {
    const area = storageArea();
    const got = area ? await area.get(STORAGE_KEY) : {};
    cachedState = Object.assign({}, DEFAULT_STATE, got[STORAGE_KEY] || {});
  } catch (e) {
    cachedState = Object.assign({}, DEFAULT_STATE);
  }
  return cachedState;
}

async function saveState() {
  if (!cachedState) return;
  try {
    const area = storageArea();
    if (area) await area.set({ [STORAGE_KEY]: cachedState });
  } catch (e) {
    // storage 不可用时忽略，内存状态仍可用
  }
}

// 串行执行，避免 webRequest / 页面消息并发写状态相互覆盖
let chain = Promise.resolve();
function enqueue(task) {
  chain = chain.then(task).catch((err) => console.warn("[wxread-bash-ext]", err));
  return chain;
}

function notifyStateChanged() {
  try {
    const p = chrome.runtime.sendMessage({ type: "stateChanged" });
    if (p && typeof p.catch === "function") p.catch(() => {});
  } catch (e) {
    // 弹出面板未打开时没有接收方，忽略
  }
}

function publicState(s) {
  const a = s.auto || null;
  return {
    capturing: !!s.capturing,
    auto: a
      ? {
          runId: a.runId || "",
          total: a.urls.length,
          index: a.index,
          done: !!a.done,
          phase: a.phase || "waiting",
          error: a.error || "",
          label: autoLabel(a),
        }
      : null,
    captures: (s.captures || []).map((c) => ({
      time: c.time,
      bash: c.bash,
      parsed: c.parsed,
      warnings: c.warnings || [],
    })),
  };
}

/* ---------- curl 生成 ---------- */

function hasSingleQuote(v) {
  return String(v == null ? "" : v).indexOf("'") !== -1;
}

function buildBash(rec) {
  const lines = [];
  const warnings = [];
  const url = rec.url || READ_URL;

  lines.push("curl '" + url + "'");
  if (hasSingleQuote(url)) warnings.push("URL 含单引号");

  let cookieLine = "";
  for (const h of rec.headers || []) {
    if (!h || typeof h.name !== "string" || h.name === "") continue;
    if (h.name.indexOf(":") === 0) continue;
    if (h.name.toLowerCase() === "cookie") {
      cookieLine = String(h.value == null ? "" : h.value);
      continue;
    }
    if (hasSingleQuote(h.value)) warnings.push("请求头 " + h.name + " 的值含单引号，可能被项目正则截断");
    lines.push("  -H '" + h.name + ": " + h.value + "'");
  }

  if (cookieLine) {
    if (hasSingleQuote(cookieLine)) warnings.push("Cookie 含单引号，可能被项目正则截断");
    lines.push("  -b '" + cookieLine + "'");
  }

  if (rec.body) {
    if (hasSingleQuote(rec.body)) warnings.push("请求体含单引号（项目不读取请求体，不影响）");
    lines.push("  --data-raw '" + rec.body + "'");
  }

  return { bash: lines.join(" \\\n"), warnings };
}

/* ---------- Cookie：chrome.cookies（含 HttpOnly） ---------- */

// Safari 18+ 后台调用 cookies.getAll({url}) 常返回空数组（已知 bug），
// 官方绕过方式是带 storeId 查询；这里再叠加根路径 / domain / 按名字单查，
// 并合并弹出面板（扩展页面）读取到的 Cookie，弹出面板里通常能拿到全量。
function cookieDomainOk(c) {
  if (!c || !c.name) return false;
  const d = String(c.domain || "");
  // 查询本身已限定 weread 域名；只有明确属于其他域名时才丢弃
  return d === "" || d.indexOf("weread.qq.com") !== -1;
}

function cookiesGetAll(details, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    const finish = (list) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolve(Array.isArray(list) ? list : []);
    };
    timer = setTimeout(() => finish([]), timeoutMs || 800);
    try {
      if (!chrome.cookies || !chrome.cookies.getAll) {
        finish([]);
        return;
      }
      const maybe = chrome.cookies.getAll(details, (list) => {
        if (chrome.runtime && chrome.runtime.lastError) finish([]);
        else finish(list);
      });
      if (maybe && typeof maybe.then === "function") {
        maybe.then(finish).catch(() => finish([]));
      }
    } catch (e) {
      finish([]);
    }
  });
}

function cookiesGet(details, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    const finish = (c) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolve(c || null);
    };
    timer = setTimeout(() => finish(null), timeoutMs || 800);
    try {
      if (!chrome.cookies || !chrome.cookies.get) {
        finish(null);
        return;
      }
      const maybe = chrome.cookies.get(details, (c) => {
        if (chrome.runtime && chrome.runtime.lastError) finish(null);
        else finish(c);
      });
      if (maybe && typeof maybe.then === "function") {
        maybe.then(finish).catch(() => finish(null));
      }
    } catch (e) {
      finish(null);
    }
  });
}

function cookieStores() {
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    const finish = (list) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolve(Array.isArray(list) ? list : []);
    };
    timer = setTimeout(() => finish([]), 800);
    try {
      if (!chrome.cookies || !chrome.cookies.getAllCookieStores) {
        finish([]);
        return;
      }
      const maybe = chrome.cookies.getAllCookieStores((list) => finish(list));
      if (maybe && typeof maybe.then === "function") {
        maybe.then(finish).catch(() => finish([]));
      }
    } catch (e) {
      finish([]);
    }
  });
}

function addCookiePairs(map, str) {
  for (const part of String(str || "").split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k && !map.has(k)) map.set(k, v); // 已有键不覆盖（真请求头里的值优先）
  }
}

function mergeCookieStrings(existing, extra) {
  const map = new Map();
  addCookiePairs(map, existing);
  addCookiePairs(map, extra);
  const out = [];
  map.forEach((v, k) => out.push(k + "=" + v));
  return out.join("; ");
}

// 返回 { str, diag: { doc, api, jar, stores } }
async function collectCookies(msg, jar) {
  const map = new Map();
  addCookiePairs(map, msg && msg.docCookie);
  const docCount = map.size;

  const jarList = Array.isArray(jar) ? jar : [];
  const beforeJar = map.size;
  for (const c of jarList) {
    if (cookieDomainOk(c)) map.set(String(c.name), c.value == null ? "" : String(c.value));
  }
  const jarCount = Math.max(0, map.size - beforeJar);

  const hasLogin = () => !!(map.get("wr_vid") && map.get("wr_rt"));

  const stores = await cookieStores();
  const ids = [null];
  for (const st of stores) if (st && st.id != null) ids.push(st.id);

  const beforeApi = map.size;
  for (const id of ids) {
    for (const url of [READ_URL, "https://weread.qq.com/"]) {
      if (hasLogin()) break;
      const details = { url };
      if (id != null) details.storeId = id;
      for (const c of await cookiesGetAll(details)) {
        if (cookieDomainOk(c)) map.set(String(c.name), c.value == null ? "" : String(c.value));
      }
    }
    if (hasLogin()) break;
    const byDomain = { domain: "weread.qq.com" };
    if (id != null) byDomain.storeId = id;
    for (const c of await cookiesGetAll(byDomain)) {
      if (cookieDomainOk(c)) map.set(String(c.name), c.value == null ? "" : String(c.value));
    }
  }
  // 登录态关键 Cookie 再按名字单独 get，兼容 getAll 被裁剪的实现
  for (const name of ["wr_vid", "wr_rt", "wr_skey"]) {
    if (map.get(name)) continue;
    for (const id of ids) {
      const details = { name: name, url: READ_URL };
      if (id != null) details.storeId = id;
      const c = await cookiesGet(details);
      if (cookieDomainOk(c)) {
        map.set(String(c.name), c.value == null ? "" : String(c.value));
        break;
      }
    }
  }
  const apiCount = Math.max(0, map.size - beforeApi);

  const parts = [];
  map.forEach((v, k) => parts.push(k + "=" + v));
  return {
    str: parts.join("; "),
    diag: { doc: docCount, api: apiCount, jar: jarCount, stores: ids.length - 1 },
  };
}

/* ---------- 页面回退通道：合成请求头 ---------- */

function buildPageHeaders(msg, req) {
  const map = new Map();
  const add = (name, value) => {
    if (!name || typeof name !== "string") return;
    if (name.indexOf(":") === 0) return;
    const key = name.toLowerCase();
    if (key === "cookie" || key === "content-length") return;
    if (value == null) return;
    map.set(key, String(value));
  };
  for (const h of (req.headers || [])) add(h && h.name, h && h.value);

  const pageUrl = String((msg && msg.pageUrl) || "https://weread.qq.com/web/reader/");
  const defaults = [
    ["accept", "application/json, text/plain, */*"],
    ["accept-language", (msg && msg.lang) || "zh-CN,zh;q=0.9"],
    ["content-type", "application/json;charset=UTF-8"],
    ["origin", "https://weread.qq.com"],
    ["referer", pageUrl],
    ["user-agent", (msg && msg.ua) || (typeof navigator !== "undefined" ? navigator.userAgent : "")],
    ["sec-fetch-dest", "empty"],
    ["sec-fetch-mode", "cors"],
    ["sec-fetch-site", "same-origin"],
  ];
  for (const [k, v] of defaults) {
    if (!map.has(k) && v) map.set(k, v);
  }
  const out = [];
  map.forEach((v, k) => out.push({ name: k, value: v }));
  return out;
}

/* ---------- webRequest（iOS 18.4+ / 桌面可用；不可用时静默跳过） ---------- */

function setupWebRequest() {
  if (!chrome.webRequest) return;
  try {
    if (chrome.webRequest.onBeforeRequest) {
      chrome.webRequest.onBeforeRequest.addListener(
        (details) => {
          enqueue(async () => {
            const s = await getState();
            if (!s.capturing) return;
            if (!details.url || details.url.indexOf(READ_URL) !== 0) return;

            let body = "";
            try {
              const rb = details.requestBody;
              if (rb && rb.raw && rb.raw.length) {
                const chunks = [];
                let total = 0;
                for (const part of rb.raw) {
                  if (part && part.bytes) {
                    const arr = new Uint8Array(part.bytes);
                    chunks.push(arr);
                    total += arr.length;
                  }
                }
                if (total > 0) {
                  const merged = new Uint8Array(total);
                  let off = 0;
                  for (const arr of chunks) {
                    merged.set(arr, off);
                    off += arr.length;
                  }
                  body = new TextDecoder("utf-8").decode(merged);
                }
              } else if (rb && rb.formData) {
                const params = [];
                for (const k of Object.keys(rb.formData)) {
                  for (const v of rb.formData[k] || []) params.push([k, v]);
                }
                body = new URLSearchParams(params).toString();
              }
            } catch (e) {
              body = "";
            }

            const now = Date.now();
            s.pending = (s.pending || [])
              .filter((p) => !p.used && now - p.startedAt < PENDING_TTL_MS)
              .slice(-6);
            s.pending.push({
              requestId: details.requestId,
              url: details.url,
              method: details.method,
              startedAt: now,
              body: body,
              headers: null,
              used: false,
            });
            await saveState();
          });
        },
        { urls: [READ_URL_FILTER] },
        ["requestBody"]
      );
    }
  } catch (e) {
    // iOS 18.4 以下不支持 extraInfoSpec，交给页面回退通道
  }

  try {
    if (chrome.webRequest.onBeforeSendHeaders) {
      const onHeaders = (details) => {
        enqueue(async () => {
          const s = await getState();
          if (!s.capturing) return;
          const rec = (s.pending || []).find((p) => p.requestId === details.requestId);
          if (!rec) return;
          rec.headers = (details.requestHeaders || [])
            .filter((h) => h && typeof h.name === "string")
            .map((h) => ({ name: h.name, value: h.value == null ? "" : String(h.value) }));
          await saveState();
        });
      };
      try {
        chrome.webRequest.onBeforeSendHeaders.addListener(
          onHeaders,
          { urls: [READ_URL_FILTER] },
          ["requestHeaders", "extraHeaders"]
        );
      } catch (e) {
        chrome.webRequest.onBeforeSendHeaders.addListener(
          onHeaders,
          { urls: [READ_URL_FILTER] },
          ["requestHeaders"]
        );
      }
    }
  } catch (e) {
    // 忽略：页面回退通道仍可用
  }
}

setupWebRequest();

/* ---------- 自动依次跳转 3 个阅读页 ---------- */

function autoLabel(a) {
  if (!a) return "";
  const total = a.urls.length;
  if (a.error) return a.error;
  if (a.phase === "done") return "已完成：3 个页面均已捕获成功";
  const n = Math.min(a.index + 1, total);
  if (a.phase === "success") return "第 " + n + "/" + total + " 页已捕获，马上跳转下一页…";
  if (a.phase === "navigating") return "正在打开第 " + n + "/" + total + " 页…";
  return "第 " + n + "/" + total + " 页：等待捕获成功响应…";
}

function cleanUrl(u) {
  return String(u || "").split("#")[0].split("?")[0].replace(/\/+$/, "");
}

function samePage(a, b) {
  const x = cleanUrl(a);
  const y = cleanUrl(b);
  return !!x && !!y && (x === y || x.indexOf(y) === 0 || y.indexOf(x) === 0);
}

function tabUpdate(id, url) {
  return new Promise((resolve) => {
    try {
      if (!chrome.tabs || !chrome.tabs.update || id == null) return resolve(null);
      const maybe = chrome.tabs.update(id, { url: url, active: true }, (tab) => {
        if (chrome.runtime && chrome.runtime.lastError) return resolve(null);
        resolve(tab || null);
      });
      if (maybe && typeof maybe.then === "function") {
        maybe.then((tab) => resolve(tab || null)).catch(() => resolve(null));
      }
    } catch (e) {
      resolve(null);
    }
  });
}

function tabCreate(url) {
  return new Promise((resolve) => {
    try {
      if (!chrome.tabs || !chrome.tabs.create) return resolve(null);
      const maybe = chrome.tabs.create({ url: url, active: true }, (tab) => {
        if (chrome.runtime && chrome.runtime.lastError) return resolve(null);
        resolve(tab || null);
      });
      if (maybe && typeof maybe.then === "function") {
        maybe.then((tab) => resolve(tab || null)).catch(() => resolve(null));
      }
    } catch (e) {
      resolve(null);
    }
  });
}

function tabQueryActive() {
  return new Promise((resolve) => {
    try {
      if (!chrome.tabs || !chrome.tabs.query) return resolve(null);
      const maybe = chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        if (chrome.runtime && chrome.runtime.lastError) return resolve(null);
        resolve(Array.isArray(tabs) && tabs[0] ? tabs[0] : null);
      });
      if (maybe && typeof maybe.then === "function") {
        maybe.then((tabs) => resolve(Array.isArray(tabs) && tabs[0] ? tabs[0] : null)).catch(() => resolve(null));
      }
    } catch (e) {
      resolve(null);
    }
  });
}

// 优先在当前微信读书标签页打开；否则新开一个标签页
async function openReaderPage(url, tabId) {
  if (tabId != null) {
    const tab = await tabUpdate(tabId, url);
    if (tab && tab.id != null) return tab.id;
  }
  const active = await tabQueryActive();
  if (active && active.id != null && typeof active.url === "string" && active.url.indexOf("https://weread.qq.com/") === 0) {
    const tab = await tabUpdate(active.id, url);
    if (tab && tab.id != null) return tab.id;
  }
  const created = await tabCreate(url);
  if (created && created.id != null) return created.id;
  return null;
}

// 用户输入的链接归一化：空 => 用默认；缺协议补 https://；只允许 weread.qq.com
function normalizeCustomUrl(v) {
  let u = String(v == null ? "" : v).trim();
  if (!u) return "";
  if (!/^https?:\/\//i.test(u)) u = "https://" + u;
  try {
    const p = new URL(u);
    if (p.protocol !== "https:" && p.protocol !== "http:") return "";
    if (p.hostname !== "weread.qq.com") return "";
    return u;
  } catch (e) {
    return "";
  }
}

function buildAutoUrls(s) {
  const c = Array.isArray(s && s.customUrls) ? s.customUrls : [];
  return READER_PAGES.map(function (def, i) {
    return normalizeCustomUrl(c[i]) || def;
  });
}

async function startAutoFlow(s) {
  const runId = Date.now() + "-" + Math.random().toString(36).slice(2, 8);
  const now = Date.now();
  s.capturing = true;
  s.captures = [];
  s.pending = [];
  const autoUrls = buildAutoUrls(s);
  s.auto = {
    runId: runId,
    urls: autoUrls,
    index: 0,
    tabId: null,
    phase: "waiting",
    deadline: now + PAGE_WAIT_MS,
    error: "",
    done: false,
    lastReopenAt: 0,
  };
  await saveState();
  notifyStateChanged();

  const tabId = await openReaderPage(autoUrls[0], null);
  const st = await getState();
  if (st.auto && st.auto.runId === runId) {
    st.auto.tabId = tabId;
    await saveState();
    notifyStateChanged();
  }
}

// 本页成功捕获后：把下一跳地址交给 content 去跳转；最后一页则收尾
async function advanceAutoAfterCapture(s, pageUrl) {
  const a = s.auto;
  if (!a || a.done || a.error || !s.capturing) return null;
  if (a.phase !== "waiting") return null;
  if (!samePage(pageUrl, a.urls[a.index])) return null;

  const next = a.index + 1;
  if (next >= a.urls.length) {
    a.done = true;
    a.phase = "done";
    a.error = "";
    s.capturing = false;
    await saveState();
    notifyStateChanged();
    return { done: true, runId: a.runId };
  }

  a.index = next;
  a.phase = "waiting";
  a.deadline = Date.now() + PAGE_WAIT_MS;
  await saveState();
  notifyStateChanged();
  return { url: a.urls[next], runId: a.runId };
}

// 巡检：单页等待超时结束本轮；标签页被关掉则重新打开当前页
async function checkAutoFlow(s) {
  const a = s.auto;
  if (!a || a.done || !s.capturing) return;
  const now = Date.now();

  if (a.phase === "waiting" && now > (a.deadline || now + PAGE_WAIT_MS)) {
    const total = a.urls.length;
    a.error = "第 " + Math.min(a.index + 1, total) + "/" + total + " 页等待超时，未捕获到成功响应";
    a.done = true;
    a.phase = "timeout";
    s.capturing = false;
    await saveState();
    notifyStateChanged();
    return;
  }

  if (a.phase === "waiting" && a.tabId != null && now - (a.lastReopenAt || 0) > 5000) {
    let alive = true;
    try {
      const p = chrome.tabs.get(a.tabId);
      if (p && typeof p.then === "function") await p.catch(() => { alive = false; });
    } catch (e) {
      alive = false;
    }
    if (!alive) {
      a.lastReopenAt = now;
      a.deadline = now + PAGE_WAIT_MS;
      const url = a.urls[a.index];
      await saveState();
      const tabId = await openReaderPage(url, null);
      const st = await getState();
      if (st.auto && st.auto.runId === a.runId && st.auto.index === a.index && !st.auto.done) {
        st.auto.tabId = tabId;
        await saveState();
        notifyStateChanged();
      }
    }
  }
}

/* ---------- 页面消息处理 ---------- */

async function handlePageRead(msg) {
  const s = await getState();
  if (!s.capturing) return null;
  if (Number(msg.succ) !== 1 || !msg.hasSynckey) return null;

  const req = msg.req || {};
  const reqUrl = String(req.url || "");
  if (reqUrl.indexOf(READ_URL) !== 0) return null;

  const now = Date.now();
  const ck = await collectCookies(msg, s.jar);

  // 优先用 webRequest 捕获的真实请求头（iOS 18.4+ / 桌面）
  let rec = null;
  const candidates = (s.pending || []).filter(
    (p) => p.headers && p.headers.length && !p.used && now - p.startedAt < PENDING_TTL_MS
  );
  const viaWebRequest = candidates.length > 0;
  if (candidates.length) {
    rec = candidates[candidates.length - 1];
    rec.used = true;
    s.pending = s.pending.filter((p) => p.requestId !== rec.requestId);
    rec.headers = rec.headers || [];
    // 个别 Safari 版本的 webRequest 头里没有 Cookie：用多路读取结果补齐
    let cookieHeader = null;
    rec.headers = rec.headers.map((h) => {
      if (h && String(h.name).toLowerCase() === "cookie") {
        cookieHeader = mergeCookieStrings(h.value, ck.str);
        return { name: h.name, value: cookieHeader };
      }
      return h;
    });
    if (cookieHeader === null) {
      if (!ck.str) return null;
      rec.headers.push({ name: "cookie", value: ck.str });
    }
    // 缺 x-wrpa-0 时用页面钩子捕获的值补上
    if (!rec.headers.some((h) => h && String(h.name).toLowerCase() === "x-wrpa-0")) {
      const pageHdr = buildPageHeaders(msg, req).find((h) => h.name === "x-wrpa-0");
      if (pageHdr) rec.headers.push(pageHdr);
    }
  } else {
    // 回退：页面钩子请求信息 + chrome.cookies（含 HttpOnly）+ 常规头
    if (!ck.str) return null;
    const headers = buildPageHeaders(msg, req);
    headers.push({ name: "cookie", value: ck.str });
    rec = {
      url: reqUrl,
      method: req.method || "POST",
      body: req.body || "",
      headers: headers,
    };
  }

  const built = buildBash(rec);
  const parsed = WxreadBashParser.parseCurlBash(built.bash);
  if (!parsed || !parsed.cookies || Object.keys(parsed.cookies).length === 0) return null;

  const warnings = built.warnings.slice();
  if (!parsed.cookies.wr_vid || !parsed.cookies.wr_rt) {
    const d = ck.diag;
    warnings.push(
      "缺少 wr_vid / wr_rt（诊断：document.cookie " + d.doc + " 个 · 接口补 " + d.api +
        " 个 · 面板缓存 " + d.jar + " 个 · storeId " + d.stores + " 个 · 通道 " +
        (viaWebRequest ? "webRequest" : "页面") + "）"
    );
  }

  s.captures.push({
    time: now,
    bash: built.bash,
    parsed: parsed,
    warnings: warnings,
  });
  s.pending = (s.pending || []).filter((p) => !p.used);
  if (s.captures.length >= HARD_MAX) s.capturing = false;

  await saveState();
  notifyStateChanged();

  const next = await advanceAutoAfterCapture(s, msg.pageUrl || "");
  return next;
}

/* ---------- 消息通道 ---------- */

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== "object" || typeof msg.type !== "string") return;

  if (msg.type === "getState") {
    enqueue(async () => {
      const s = await getState();
      await checkAutoFlow(s);
      const st = await getState();
      sendResponse(publicState(st));
    });
    return true;
  }

  // 轻量状态查询：只给悬浮球用（不带 captures / bash，减小消息体积）
  if (msg.type === "state") {
    enqueue(async () => {
      const s = await getState();
      await checkAutoFlow(s);
      const st = await getState();
      const a = st.auto || null;
      sendResponse({
        capturing: !!st.capturing,
        auto: a
          ? {
              runId: a.runId || "",
              total: a.urls.length,
              index: a.index,
              done: !!a.done,
              phase: a.phase || "waiting",
              error: a.error || "",
              label: autoLabel(a),
            }
          : null,
      });
    });
    return true;
  }

  // 悬浮球点击：直接弹出 Safari 原生的扩展弹窗（popup.html）。
  // content script 不能直接调用 action API，所以由后台调 chrome.action.openPopup()；
  // 旧系统/Safari 不支持或被拒时回 ok:false，前端回退到页内面板。
  if (msg.type === "openActionPopup") {
    (function () {
      try {
        var actionApi =
          (typeof chrome !== "undefined" && chrome.action) ||
          (typeof browser !== "undefined" && browser.action) ||
          null;
        if (!actionApi || typeof actionApi.openPopup !== "function") {
          sendResponse({ ok: false, error: "openPopup unsupported" });
          return;
        }
        var p = actionApi.openPopup();
        if (p && typeof p.then === "function") {
          p.then(function () {
            sendResponse({ ok: true });
          }).catch(function (err) {
            sendResponse({ ok: false, error: String(err) });
          });
        } else {
          sendResponse({ ok: true });
        }
      } catch (e) {
        sendResponse({ ok: false, error: String(e) });
      }
    })();
    return true;
  }

  if (msg.type === "start") {
    enqueue(async () => {
      const s = await getState();
      s.auto = null;
      s.capturing = true;
      s.captures = [];
      s.pending = [];
      await saveState();
      notifyStateChanged();
    }).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === "startAuto") {
    enqueue(async () => {
      const s = await getState();
      await startAutoFlow(s);
    }).then(() => sendResponse({ ok: true }));
    return true;
  }

  // App 设置页通过 URL hash 传来的自定义 3 个链接
  if (msg.type === "setAutoUrls") {
    enqueue(async () => {
      const s = await getState();
      const arr = Array.isArray(msg.urls) ? msg.urls : [];
      const cleaned = [0, 1, 2].map(function (i) {
        return normalizeCustomUrl(arr[i]);
      });
      // 保存归一化后的值（空字符串表示该位用默认）
      s.customUrls = cleaned;
      await saveState();
      sendResponse({ ok: true, urls: cleaned });
    });
    return true;
  }

  if (msg.type === "stop") {
    enqueue(async () => {
      const s = await getState();
      s.capturing = false;
      s.auto = null;
      s.captures = [];
      s.pending = [];
      await saveState();
      notifyStateChanged();
    }).then(() => sendResponse({ ok: true }));
    return true;
  }

  // 弹出面板在扩展页面里读取 Cookie 后同步给后台（Safari 后台接口可能返回空）
  if (msg.type === "cookieJar") {
    enqueue(async () => {
      const s = await getState();
      const list = Array.isArray(msg.cookies) ? msg.cookies : [];
      s.jar = list
        .map((c) => ({
          name: String((c && c.name) || ""),
          value: c && c.value != null ? String(c.value) : "",
          domain: String((c && c.domain) || "weread.qq.com"),
        }))
        .filter((c) => c.name);
      await saveState();
      sendResponse({ ok: true, count: s.jar.length });
    });
    return true;
  }

  if (msg.type === "pageRead") {
    enqueue(async () => {
      const next = await handlePageRead(msg);
      sendResponse({ ok: true, next: next || null });
    });
    return true;
  }

  if (msg.type === "pageReady") {
    enqueue(async () => {
      const s = await getState();
      const a = s.auto;
      const active = !!(s.capturing && a && !a.done && a.phase === "waiting" && samePage(msg.pageUrl, a.urls[a.index]));
      sendResponse(active ? { autoActive: true, deadline: a.deadline, runId: a.runId } : { autoActive: false });
    });
    return true;
  }

  if (msg.type === "autoTimeout") {
    enqueue(async () => {
      const s = await getState();
      const a = s.auto;
      if (a && !a.done && s.capturing && a.runId === msg.runId && a.phase === "waiting" && samePage(msg.pageUrl, a.urls[a.index])) {
        if (Date.now() >= (a.deadline || 0) - 1000) {
          a.error = "第 " + Math.min(a.index + 1, a.urls.length) + "/" + a.urls.length + " 页等待超时，未捕获到成功响应";
          a.done = true;
          a.phase = "timeout";
          s.capturing = false;
          await saveState();
          notifyStateChanged();
        }
      }
      sendResponse({ ok: true });
    });
    return true;
  }
});

/* ---------- 自动流程巡检（每秒一次，无流程时零开销；SW 被挂起时由页面兜底） ---------- */

setInterval(() => {
  enqueue(async () => {
    const s = await getState();
    await checkAutoFlow(s);
  });
}, AUTO_CHECK_MS);
