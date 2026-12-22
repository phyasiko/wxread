/*
 * 隔离世界内容脚本（iOS Safari 版）：
 * 1. 接收 page-hook.js 发来的阅读请求 + 响应信息，附上页面 URL / UA / 语言 /
 *    非 HttpOnly Cookie（document.cookie 兜底），转发给后台 service worker；
 * 2. 后台在自动获取流程中返回下一跳地址时，在当前标签页内直接跳转（不依赖后台
 *    定时器，避免 iOS 后台 service worker 被挂起后流程卡住）；
 * 3. 每次页面加载后询问后台是否正在等待本页，并在后台给出的 deadline 到点时
 *    上报超时（同样用页面里的计时器兜底）；
 * 4. 仅在微信读书电脑版界面（/web、/web/... 路径）右下角注入液态玻璃悬浮球（只负责点击，不显示任何状态），
 *    点一下经由后台调 chrome.action.openPopup() 直接弹出 Safari 原生的扩展弹窗（popup.html）；
 *    其他页面不显示悬浮球；
 * 5. 其余非电脑版路径自动切到电脑版书架；首页 / 与 /web/* 一样保留不动（首页是电脑版首页）。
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

  // 首页 "/" 与 /web/* 都是电脑版界面（首页在桌面 UA 下即电脑版首页，由 page-hook 伪装 UA），
  // 保留不切换；其它非电脑版路径才自动切到电脑版书架。
  function isPcPath(pathname) {
    var p = pathname || "";
    return p === "/" || p === "/web" || p.indexOf("/web/") === 0;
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

  // 悬浮球使用「液态玻璃」样式（用户提供的 #vgl-btn 参考样式）：
  // 56px 正圆、半透明玻璃底 + 高光、按下缩放 .88；不参与任何状态显示，只负责点击呼出弹窗。
  // 点一下由后台调 chrome.action.openPopup() 直接弹出 Safari 原生扩展弹窗（popup.html）。
  var FAB_HTML =
    '<style>' +
    '.fab{position:fixed;right:calc(16px + env(safe-area-inset-right));bottom:calc(92px + env(safe-area-inset-bottom));' +
    'width:56px;height:56px;box-sizing:border-box;padding:0;margin:0;border-radius:50%;z-index:2147483647;' +
    'display:flex;align-items:center;justify-content:center;cursor:pointer;color:#1a1b20;' +
    '-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none;overflow:hidden;isolation:isolate;' +
    'border:.5px solid rgba(255,255,255,.40);' +
    'background:radial-gradient(120% 120% at 30% 22%,rgba(255,255,255,.52),rgba(255,255,255,.04) 58%,rgba(255,255,255,.16)),' +
    'linear-gradient(150deg,rgba(255,255,255,.20),rgba(255,255,255,.02) 50%,rgba(255,255,255,.12));' +
    '-webkit-backdrop-filter:blur(13px) saturate(160%);backdrop-filter:blur(13px) saturate(160%);' +
    'box-shadow:inset 0 1px 1px rgba(255,255,255,.60),inset 0 -1px 2px rgba(255,255,255,.22),0 8px 20px -8px rgba(0,0,0,.38),0 2px 6px rgba(0,0,0,.10);' +
    'transition:transform .18s ease,box-shadow .25s ease,color .25s ease;touch-action:manipulation}' +
    '.fab::before{content:"";position:absolute;inset:0;border-radius:50%;pointer-events:none;' +
    'background:linear-gradient(180deg,rgba(255,255,255,.30) 0%,rgba(255,255,255,.04) 42%,rgba(255,255,255,0) 66%),' +
    'radial-gradient(60% 40% at 50% 102%,rgba(255,255,255,.22),transparent 72%)}' +
    '.fab:active{transform:scale(.88)}' +
    '.fab .vgl-icon{display:flex;align-items:center;justify-content:center;position:relative;z-index:3;line-height:0;pointer-events:none}' +
    '.fab .vgl-icon svg{display:block;pointer-events:none}' +
    '</style>' +
    '<button class="fab" type="button" aria-label="打开 Build Bash 弹窗" title="Build Bash">' +
    '<span class="vgl-icon" aria-hidden="true">' +
    '<svg class="vgl-svg" viewBox="0 0 24 24" width="25" height="25" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M11 3.5l1.7 4.6 4.6 1.7-4.6 1.7L11 16.1l-1.7-4.6L4.7 9.8l4.6-1.7L11 3.5z"/>' +
    '<path d="M18.2 14.2l.9 2.4 2.4.9-2.4.9-.9 2.4-.9-2.4-2.4-.9 2.4-.9.9-2.4z"/></svg>' +
    '</span></button>';

  // 弹窗被拒绝 / 尚未就绪时（Safari 偶发第一次 openPopup 没弹出）：短时间补发一次，
  // 避免"点了一下没反应"。只由点击（click）触发一次，不重复发，避免 Safari 报
  // "Another popup is already open" 把首次弹窗顶掉。
  var POPUP_BUSY = false;
  function requestActionPopup() {
    if (POPUP_BUSY) return;
    POPUP_BUSY = true;
    var attempt = 0;
    function fire() {
      attempt++;
      openActionPopup(function (ok) {
        if (ok) {
          POPUP_BUSY = false;
          return;
        }
        if (attempt < 2) {
          setTimeout(fire, 120);
          return;
        }
        POPUP_BUSY = false;
      });
    }
    fire();
  }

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
    // 只监听 click：触摸抬起后 Safari 很快派发 click；若同时在 pointerdown 里发一次，
    // 两次 openPopup 挨得太近，Safari 会报 "Another popup is already open" 把弹窗顶掉。
    fab.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      requestActionPopup();
    });
  }

  /* ---------- 悬浮球只在微信读书界面显示 ---------- */
  // 微信读书「界面」= 电脑版界面（首页 / 与 /web、/web/shelf、/web/reader/...、/web/book/...）。
  // 本脚本只注入 weread.qq.com，这里按路径区分；其它路径（登录、活动页等）不显示悬浮球。
  // SPA 切换路径时重新判定。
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
