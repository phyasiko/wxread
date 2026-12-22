/*
 * 隔离世界内容脚本（iOS Safari 版）：
 * 1. 接收 page-hook.js 发来的阅读请求 + 响应信息，附上页面 URL / UA / 语言 /
 *    非 HttpOnly Cookie（document.cookie 兜底），转发给后台 service worker；
 * 2. 后台在自动获取流程中返回下一跳地址时，在当前标签页内直接跳转（不依赖后台
 *    定时器，避免 iOS 后台 service worker 被挂起后流程卡住）；
 * 3. 每次页面加载后询问后台是否正在等待本页，并在后台给出的 deadline 到点时
 *    上报超时（同样用页面里的计时器兜底）；
 * 4. 仅在微信读书电脑版界面（/web、/web/... 路径）右下角注入液态玻璃悬浮球（同时显示自动获取进度/完成状态），
 *    点一下经由后台调 chrome.action.openPopup() 直接弹出 Safari 原生的扩展弹窗（popup.html），
 *    不再自建页内面板；其他页面不显示悬浮球；
 * 5. 非电脑版路径（手机版 / 根路径）自动切到电脑版书架，手机版没有登录入口。
 */
(function () {
  "use strict";

  var isTop = true;
  try {
    isTop = window.top === window;
  } catch (e) {
    isTop = false;
  }

  function send(msg) {
    return new Promise(function (resolve) {
      try {
        chrome.runtime.sendMessage(msg, function (res) {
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

  function getDocCookie() {
    try {
      return document.cookie || "";
    } catch (e) {
      return "";
    }
  }

  // 让后台调 chrome.action.openPopup()，直接弹 Safari 原生的扩展弹窗（popup.html）。
  // content script 不能直接调 action API，必须经由 background。
  function openActionPopup(cb) {
    send({ type: "openActionPopup" }).then(function (res) {
      if (typeof cb === "function") cb(!!(res && res.ok));
    });
  }

  /* ---------- 微信读书默认电脑版（手机版没有登录入口） ---------- */

  function isPcPath(pathname) {
    return pathname === "/web" || (pathname || "").indexOf("/web/") === 0;
  }

  function ensurePcVersion() {
    if (!isTop || isPcPath(location.pathname || "")) return false;
    try {
      // 只自动跳一次，避免登录页/根路径来回重定向造成死循环
      if (sessionStorage.getItem("__wxreadBashExtToPc")) return false;
      sessionStorage.setItem("__wxreadBashExtToPc", "1");
      location.replace("https://weread.qq.com/web/shelf");
      return true;
    } catch (e) {
      return false;
    }
  }

  /* ---------- 悬浮球 ---------- */

  var HOST_ID = "wxread-bash-ext-host";

  // 悬浮球状态：idle（待机）/ listening（监听中）/ auto（自动获取中）/ done（已完成）/ error（失败）
  var launcherState = { kind: "idle", text: "", sub: "" };
  // 自动流程成功后，悬浮球上的绿色提示保留一会儿再回到待机
  var launcherDoneTimer = null;
  var launcherDoneKey = "";

  // 悬浮球使用「液态玻璃」样式（用户提供的 #vgl-btn 参考样式）：
  // 56px 正圆、半透明玻璃底 + 高光、按下缩放 .88；同时作为状态显示器（1/2/3、完成变绿、失败变红）。
  // 点一下由后台调 chrome.action.openPopup() 直接弹出 Safari 原生扩展弹窗（popup.html）。
  var FAB_HTML =
    '<style>' +
    '.fab{position:fixed;right:calc(16px + env(safe-area-inset-right));bottom:calc(92px + env(safe-area-inset-bottom));' +
    'width:56px;height:56px;box-sizing:border-box;padding:0;margin:0;border-radius:50%;z-index:2147483647;' +
    'display:flex;align-items:center;justify-content:center;cursor:pointer;color:#1a1b20;' +
    '-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none;overflow:hidden;isolation:isolate;' +
    'border:.5px solid rgba(255,255,255,.40);' +
    'background:radial-gradient(120% 120% at 30% 8%,rgba(255,255,255,.52),rgba(255,255,255,.04) 58%,rgba(255,255,255,.16)),' +
    'linear-gradient(150deg,rgba(255,255,255,.20),rgba(255,255,255,.02) 50%,rgba(255,255,255,.12));' +
    '-webkit-backdrop-filter:blur(13px) saturate(160%);backdrop-filter:blur(13px) saturate(160%);' +
    'box-shadow:inset 0 1px 1px rgba(255,255,255,.60),inset 0 -1px 2px rgba(255,255,255,.22),0 8px 20px -8px rgba(0,0,0,.38),0 2px 6px rgba(0,0,0,.10);' +
    'transition:transform .18s ease,box-shadow .25s ease,color .25s ease}' +
    '.fab::before{content:"";position:absolute;inset:0;border-radius:50%;pointer-events:none;' +
    'background:linear-gradient(180deg,rgba(255,255,255,.30) 0%,rgba(255,255,255,.04) 42%,rgba(255,255,255,0) 66%),' +
    'radial-gradient(60% 40% at 50% 102%,rgba(255,255,255,.22),transparent 72%)}' +
    '.fab:active{transform:scale(.88)}' +
    '.fab.vgl-ok{color:#0b6b3a;' +
    'background:radial-gradient(120% 120% at 30% 8%,rgba(255,255,255,.52),rgba(255,255,255,.04) 58%,rgba(255,255,255,.18)),' +
    'linear-gradient(150deg,rgba(56,216,124,.46),rgba(18,160,88,.54) 50%,rgba(52,200,116,.42));' +
    'box-shadow:inset 0 1px 1px rgba(255,255,255,.6),0 8px 24px -8px rgba(0,180,90,.5),0 2px 6px rgba(0,0,0,.10)}' +
    '.fab.vgl-err{color:#a1121f;' +
    'box-shadow:inset 0 1px 1px rgba(255,255,255,.6),0 8px 24px -8px rgba(255,60,60,.45),0 2px 6px rgba(0,0,0,.10)}' +
    '.fab .vgl-icon{display:flex;align-items:center;justify-content:center;position:relative;z-index:3;line-height:0}' +
    '.fab .vgl-icon svg{display:block}' +
    '.fab .vgl-num{display:none;font:700 19px/1 -apple-system,"SF Pro Text","PingFang SC",sans-serif}' +
    '.fab .vgl-dot{display:none;width:14px;height:14px;border-radius:50%;background:#1f9d55;box-shadow:0 0 0 3px rgba(31,157,85,.22)}' +
    '.fab[data-kind="listening"] .vgl-svg{display:none}' +
    '.fab[data-kind="listening"] .vgl-dot{display:block}' +
    '.fab[data-kind="auto"] .vgl-svg{display:none}' +
    '.fab[data-kind="auto"] .vgl-num{display:block;color:#0f6cbd}' +
    '.fab[data-kind="error"] .vgl-svg{display:none}' +
    '.fab[data-kind="error"] .vgl-num{display:block}' +
    '</style>' +
    '<button class="fab" type="button" data-kind="idle" aria-label="打开微信读书 Bash 弹窗" title="微信读书 Bash">' +
    '<span class="vgl-icon" aria-hidden="true">' +
    '<svg class="vgl-svg" viewBox="0 0 24 24" width="25" height="25" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M11 3.5l1.7 4.6 4.6 1.7-4.6 1.7L11 16.1l-1.7-4.6L4.7 9.8l4.6-1.7L11 3.5z"/>' +
    '<path d="M18.2 14.2l.9 2.4 2.4.9-2.4.9-.9 2.4-.9-2.4-2.4-.9 2.4-.9.9-2.4z"/></svg>' +
    '<span class="vgl-num"></span><span class="vgl-dot"></span>' +
    '</span></button>';

  function mountLauncher() {
    if (!isTop || !document.body) return;
    if (document.getElementById(HOST_ID)) return;

    var host = document.createElement("div");
    host.id = HOST_ID;
    host.style.cssText = "position:fixed;inset:auto 0 0 auto;width:0;height:0;z-index:2147483647;";
    document.body.appendChild(host);

    var root = host.attachShadow ? host.attachShadow({ mode: "open" }) : host;
    root.innerHTML = FAB_HTML;

    var fab = root.querySelector(".fab");
    fab.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      // 点一下只呼出 Safari 原生的扩展弹窗（popup.html）；不再自建页内面板
      openActionPopup();
    });
    // 首次挂载后立刻按当前状态刷新一次（比如刷新页面后自动流程还在进行）
    refreshLauncherState();
    startLauncherPoll();
  }

  /* ---------- 悬浮球状态显示（自动获取/监听进行中也能看到进度） ---------- */

  function applyLauncherState(st) {
    var rootEl = document.getElementById(HOST_ID);
    var btn = rootEl && rootEl.shadowRoot && rootEl.shadowRoot.querySelector(".fab");
    if (!btn) return;
    var t = btn.querySelector(".vgl-num");
    var kind = "idle";
    var text = "";
    var label = "打开微信读书 Bash 弹窗";
    var a = st && st.auto;
    var capturing = !!(st && st.capturing);

    if (a && a.done && !a.error) {
      kind = "done";
      text = "";
      label = "微信读书 Bash：完成";
    } else if (a && a.error) {
      kind = "error";
      text = "!";
      label = "微信读书 Bash：失败";
    } else if (a && !a.done && capturing) {
      kind = "auto";
      text = String(Math.min((a.index || 0) + 1, a.total || 3));
      label = "微信读书 Bash：获取中 " + text + "/" + (a.total || 3);
    } else if (capturing) {
      kind = "listening";
      text = "";
      label = "微信读书 Bash：监听中";
    }

    // 成功后保留几秒，然后回到待机（避免每次轮询都重置计时器）
    var doneKey = a && a.done && !a.error ? String(a.runId || a.label || "") : "";
    if (kind === "done" && doneKey && doneKey !== launcherDoneKey) {
      launcherDoneKey = doneKey;
      clearTimeout(launcherDoneTimer);
      launcherDoneTimer = setTimeout(function () {
        launcherDoneTimer = null;
        launcherDoneKey = doneKey;
        applyLauncherState({ capturing: false, auto: null });
      }, 6000);
    }

    btn.setAttribute("data-kind", kind);
    btn.classList.toggle("vgl-ok", kind === "done");
    btn.classList.toggle("vgl-err", kind === "error");
    if (t) t.textContent = text;
    btn.setAttribute("aria-label", label);
  }

  function refreshLauncherState() {
    if (!isTop) return;
    send({ type: "state" }).then(function (st) {
      if (st) applyLauncherState(st);
    });
  }

  var launcherPollStarted = false;
  function startLauncherPoll() {
    if (launcherPollStarted) return;
    launcherPollStarted = true;
    // 用 setTimeout 自循环（有些环境/测试沙箱没有 setInterval）
    function tick() {
      // 只在有微信读书界面且悬浮球存在时轮询
      try {
        if (isTop && document.getElementById(HOST_ID)) refreshLauncherState();
      } catch (e) {}
      setTimeout(tick, 1500);
    }
    setTimeout(tick, 1500);
  }

  /* ---------- 悬浮球只在微信读书界面显示 ---------- */
  // 微信读书「界面」= 电脑版路径（/web、/web/shelf、/web/reader/...、/web/book/...）。
  // 本脚本只注入 weread.qq.com，这里按路径区分：手机版/根路径会被 ensurePcVersion 自动
  // 切到电脑版书架，不显示悬浮球；其它路径（登录、活动页等）同样不显示。SPA 切换路径时重新判定。
  function isWechatReadUi() {
    try {
      return isPcPath(location.pathname || "");
    } catch (e) {
      return false;
    }
  }

  function syncLauncherVisibility() {
    if (!isTop) return;
    if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
    var host = document.getElementById(HOST_ID);
    if (isWechatReadUi()) {
      if (!host) mountLauncher();
    } else if (host) {
      // 不在微信读书界面：移除悬浮球
      if (host.parentNode) host.parentNode.removeChild(host);
    }
  }

  function watchRouteChange() {
    if (!isTop) return;
    try {
      window.addEventListener("popstate", syncLauncherVisibility);
      window.addEventListener("hashchange", syncLauncherVisibility);
      if (window.navigation && typeof window.navigation.addEventListener === "function") {
        window.navigation.addEventListener("navigatesuccess", syncLauncherVisibility);
      }
    } catch (e) {}
    // 用 setTimeout 自循环（有些环境/测试沙箱没有 setInterval）
    function poll() {
      syncLauncherVisibility();
      setTimeout(poll, 800);
    }
    setTimeout(poll, 800);
  }

  if (isTop) {
    if (!ensurePcVersion()) {
      if (!isWechatReadUi()) {
        // 非微信读书界面：不挂悬浮球；若之后 SPA 切到电脑版路径再挂
        watchRouteChange();
      } else if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", mountLauncher, { once: true });
        watchRouteChange();
      } else {
        mountLauncher();
        watchRouteChange();
      }
    }
  }

  window.addEventListener("message", function (event) {
    if (event.source !== window) return;
    var d = event.data;
    if (!d || d.__wxreadBashExt !== true || d.kind !== "pageRead") return;

    send({
      type: "pageRead",
      pageUrl: location.href,
      ua: navigator.userAgent,
      lang: navigator.language || "zh-CN",
      docCookie: getDocCookie(),
      req: d.req || null,
      succ: d.succ,
      hasSynckey: !!d.hasSynckey,
      status: d.status || 0,
      time: d.time || Date.now(),
    }).then(function (res) {
      if (res && res.next && res.next.url) {
        setTimeout(function () {
          try {
            location.href = res.next.url;
          } catch (e) {}
        }, 500);
      }
    });
  });

  if (isTop) {
    send({ type: "pageReady", pageUrl: location.href }).then(function (res) {
      if (res && res.autoActive && res.deadline) {
        var ms = Math.max(0, res.deadline - Date.now()) + 500;
        setTimeout(function () {
          send({ type: "autoTimeout", runId: res.runId, pageUrl: location.href });
        }, ms);
      }
    });
  }
})();
