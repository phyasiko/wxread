/* global WxreadBashParser, chrome */
importScripts("parser.js");

const READ_URL = "https://weread.qq.com/web/book/read";
const READ_URL_FILTER = READ_URL + "*";
const HARD_MAX = 100; // 安全上限，正常不会触及；3 只是推荐次数，不再强制停止
const PENDING_TTL_MS = 30000;
const STORAGE_KEY = "wxreadExtState";

// 依次自动跳转的 3 个阅读页：每页成功捕获 1 次（succ==1 且带 synckey）后立即跳下一个
const READER_PAGES = [
  "https://weread.qq.com/web/reader/abc326b07192f440abcfa9ekec532f2027fec5decca5182",
  "https://weread.qq.com/web/reader/abc326b07192f440abcfa9ek1d7328e029a1d7f7abc1af1",
  "https://weread.qq.com/web/reader/abc326b07192f440abcfa9ek28932e702ea289dff076d2f",
];
const PAGE_WAIT_MS = 45000; // 单页最多等这么久，超时放弃本次流程（不卡死）
const AUTO_CHECK_MS = 1000;

const DEFAULT_STATE = {
  capturing: false,
  pending: [],
  captures: [],
  // 自动依次跳转流程：{ runId, urls, index, tabId, phase, deadline, error, done, lastReopenAt }
  auto: null,
};

let cachedState = null;

async function getState() {
  if (cachedState) return cachedState;
  try {
    const got = await chrome.storage.session.get(STORAGE_KEY);
    cachedState = Object.assign({}, DEFAULT_STATE, got[STORAGE_KEY] || {});
  } catch (e) {
    cachedState = Object.assign({}, DEFAULT_STATE);
  }
  return cachedState;
}

async function saveState() {
  if (!cachedState) return;
  try {
    await chrome.storage.session.set({ [STORAGE_KEY]: cachedState });
  } catch (e) {
    // session storage 不可用时忽略，内存状态仍可用
  }
}

// 串行执行，避免 onBeforeRequest / onBeforeSendHeaders / readResponse 并发写状态相互覆盖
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
    // 侧边栏未打开时没有接收方，忽略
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
          index: a.index, // 当前页面下标（0 起）
          done: !!a.done,
          phase: a.phase || "waiting", // waiting=等待捕获 success=已捕获 navigating=跳转中 done/timeout=结束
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

/**
 * 按 F12 “Copy as cURL (bash)” 的格式拼 bash：
 *   curl 'url' \
 *     -H 'Name: Value' \
 *     -b 'k=v; k2=v2' \
 *     --data-raw '...'
 * 每条 -H 都是单引号且 "名: 值" 冒号后一个空格，与 config.py:convert() 的正则一致。
 */
function buildBash(rec) {
  const lines = [];
  const warnings = [];
  const url = rec.url || READ_URL;

  lines.push("curl '" + url + "'");
  if (hasSingleQuote(url)) {
    // URL 里出现单引号概率极低，仅提示
    warnings.push("URL 含单引号");
  }

  let cookieLine = "";
  for (const h of rec.headers || []) {
    if (!h || typeof h.name !== "string" || h.name === "") continue;
    if (h.name.indexOf(":") === 0) continue; // HTTP/2 伪头，不输出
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

/* ---------- 事件监听 ---------- */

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

chrome.webRequest.onBeforeSendHeaders.addListener(
  (details) => {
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
  },
  { urls: [READ_URL_FILTER] },
  ["requestHeaders", "extraHeaders"]
);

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

// 复用同一个标签页依次跳转：优先更新已有 tabId，失败了再新建
async function openReaderPage(url, tabId) {
  try {
    if (tabId != null && chrome.tabs && chrome.tabs.update) {
      const p = chrome.tabs.update(tabId, { url: url, active: true });
      const tab = p && typeof p.then === "function" ? await p.catch(() => null) : null;
      if (tab && tab.id != null) return tab.id;
    }
  } catch (e) {
    // 标签页被关闭等情况，回退到新建
  }
  try {
    if (chrome.tabs && chrome.tabs.create) {
      const p = chrome.tabs.create({ url: url, active: true });
      const tab = p && typeof p.then === "function" ? await p.catch(() => null) : null;
      if (tab && tab.id != null) return tab.id;
    }
  } catch (e) {
    // 无 tabs 权限等情况：侧边栏仍可通过「跳转」按钮手动打开
  }
  return null;
}

// 启动自动流程：重置捕获结果，打开第 1 个阅读页并等待成功
async function startAutoFlow(s) {
  const runId = Date.now() + "-" + Math.random().toString(36).slice(2, 8);
  const now = Date.now();
  s.capturing = true;
  s.captures = [];
  s.pending = [];
  s.auto = {
    runId: runId,
    urls: READER_PAGES.slice(),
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

  const tabId = await openReaderPage(READER_PAGES[0], null);
  // 打开标签页期间用户可能点了停止或重新开始：只更新同一轮流程
  const st = await getState();
  if (st.auto && st.auto.runId === runId) {
    st.auto.tabId = tabId;
    await saveState();
    notifyStateChanged();
  }
}

// 本页成功捕获后：稍等页面响应结束，再推进到下一个阅读页（或收尾）
async function advanceAutoAfterCapture(s) {
  const a = s.auto;
  if (!a || a.done || a.phase !== "waiting" || !s.capturing) return;
  const runId = a.runId;
  const curStep = a.index;
  a.phase = "success";
  await saveState();
  notifyStateChanged();

  setTimeout(() => {
    enqueue(() => jumpToNextAutoPage(runId, curStep));
  }, 900);
}

async function jumpToNextAutoPage(runId, fromStep) {
  const s = await getState();
  const a = s.auto;
  if (!a || a.done || a.runId !== runId || a.index !== fromStep) return;

  const next = a.index + 1;
  if (next >= a.urls.length) {
    a.done = true;
    a.phase = "done";
    a.error = "";
    s.capturing = false; // 3 个页面都成功捕获，自动结束监听
    await saveState();
    notifyStateChanged();
    return;
  }

  const now = Date.now();
  a.index = next;
  a.phase = "navigating";
  a.deadline = now + PAGE_WAIT_MS;
  await saveState();
  notifyStateChanged();

  const tabId = await openReaderPage(a.urls[next], a.tabId);
  const st = await getState();
  if (st.auto && st.auto.runId === runId && st.auto.index === next && !st.auto.done) {
    st.auto.tabId = tabId != null ? tabId : st.auto.tabId;
    st.auto.phase = "waiting";
    await saveState();
    notifyStateChanged();
  }
}

// 巡检：单页等待超时则结束本轮（不卡死）；标签页被关掉则重新打开当前页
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
      await chrome.tabs.get(a.tabId);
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

async function handleReadResponse(msg) {
  const s = await getState();
  if (!s.capturing) return;

  const now = Date.now();
  const candidates = (s.pending || []).filter(
    (p) => p.headers && p.headers.length && !p.used && now - p.startedAt < PENDING_TTL_MS
  );
  if (!candidates.length) return;

  // 取最近一条尚未配对的 /web/book/read 请求
  const rec = candidates[candidates.length - 1];
  rec.used = true;

  // 只有 succ == 1 且响应带 synckey 才算一次成功捕获；其余（失败的阅读等）直接忽略
  if (Number(msg.succ) !== 1 || !msg.hasSynckey) {
    s.pending = s.pending.filter((p) => p.requestId !== rec.requestId);
    await saveState();
    return;
  }

  const built = buildBash(rec);
  const parsed = WxreadBashParser.parseCurlBash(built.bash);

  if (!parsed || !parsed.cookies || Object.keys(parsed.cookies).length === 0) {
    // 生成的 bash 不能被项目规则解析（极少见：头值含单引号等），忽略本次
    s.pending = s.pending.filter((p) => p.requestId !== rec.requestId);
    await saveState();
    return;
  }

  s.captures.push({
    time: now,
    bash: built.bash,
    parsed: parsed,
    warnings: built.warnings,
  });
  s.pending = (s.pending || []).filter((p) => p.requestId !== rec.requestId);

  if (s.captures.length >= HARD_MAX) {
    s.capturing = false;
  }

  await saveState();
  notifyStateChanged();

  // 自动依次跳转流程：本页成功捕获后跳到下一个阅读页（第三个成功后自动结束）
  await advanceAutoAfterCapture(s);
}

/* ---------- 消息通道 ---------- */

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== "object" || typeof msg.type !== "string") return;

  if (msg.type === "getState") {
    getState().then((s) => sendResponse(publicState(s)));
    return true;
  }

  // 开始监听（清空上一轮结果）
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

  // 获取：依次自动跳转 3 个指定阅读页，每页成功捕获一次后自动进入下一页
  if (msg.type === "startAuto") {
    enqueue(async () => {
      const s = await getState();
      await startAutoFlow(s);
    }).then(() => sendResponse({ ok: true }));
    return true;
  }

  // 停止监听并清空本轮结果：下次开始总是干净的新一轮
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

  if (msg.type === "readResponse") {
    enqueue(() => handleReadResponse(msg));
    return;
  }
});

/* ---------- 扩展安装 / 启动：点图标直接打开侧边栏 ---------- */

function enableActionClickPanel() {
  if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  }
}

chrome.runtime.onInstalled.addListener(enableActionClickPanel);
chrome.runtime.onStartup.addListener(enableActionClickPanel);
enableActionClickPanel();

/* ---------- 自动流程巡检（每秒一次，无流程时零开销） ---------- */

setInterval(() => {
  enqueue(async () => {
    const s = await getState();
    await checkAutoFlow(s);
  });
}, AUTO_CHECK_MS);
