/*
 * 隔离世界内容脚本（iOS Safari 版）：
 * 1. 接收 page-hook.js 发来的阅读请求 + 响应信息，附上页面 URL / UA / 语言 /
 *    非 HttpOnly Cookie（document.cookie 兜底），转发给后台 service worker；
 * 2. 后台在自动获取流程中返回下一跳地址时，在当前标签页内直接跳转（不依赖后台
 *    定时器，避免 iOS 后台 service worker 被挂起后流程卡住）；
 * 3. 每次页面加载后询问后台是否正在等待本页，并在后台给出的 deadline 到点时
 *    上报超时（同样用页面里的计时器兜底）；
 * 4. 页面右下角注入液态玻璃悬浮球，点开是扩展自带面板（iframe 嵌入 popup.html），
 *    不依赖 Safari 工具栏弹窗，点页面其他地方也不会被收起；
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

  /* ---------- 悬浮球 + 面板（Shadow DOM，避免被页面样式影响） ---------- */

  var HOST_ID = "wxread-bash-ext-host";

  var LAUNCHER_HTML =
    '<style>' +
    '.fab{position:fixed;right:calc(14px + env(safe-area-inset-right));bottom:calc(92px + env(safe-area-inset-bottom));' +
    'width:46px;height:46px;margin:0;padding:0;border-radius:50%;border:1px solid rgba(255,255,255,.62);' +
    'background:rgba(255,255,255,.3);-webkit-backdrop-filter:blur(22px) saturate(180%);backdrop-filter:blur(22px) saturate(180%);' +
    'box-shadow:0 8px 24px rgba(0,0,0,.22),inset 0 1px 0 rgba(255,255,255,.72);color:#1c1c1e;' +
    'font:600 19px/1 -apple-system,"SF Pro Text","PingFang SC",sans-serif;display:flex;align-items:center;justify-content:center;' +
    'cursor:pointer;-webkit-tap-highlight-color:transparent;transition:transform .16s ease,background .16s ease;z-index:2147483647}' +
    '.fab:active{transform:scale(.94)}' +
    '.fab.open{background:rgba(255,255,255,.82);font-size:15px;font-weight:700}' +
    '.sheet{position:fixed;left:50%;bottom:calc(8px + env(safe-area-inset-bottom));' +
    'width:min(calc(100vw - 16px),430px);height:min(78dvh,640px);' +
    'border-radius:22px;overflow:hidden;background:#fff;' +
    'box-shadow:0 18px 50px rgba(0,0,0,.32),0 0 0 1px rgba(255,255,255,.4) inset;' +
    'transform:translate(-50%,14px);opacity:0;pointer-events:none;' +
    'transition:opacity .18s ease,transform .2s ease;z-index:2147483646}' +
    '.sheet.open{transform:translate(-50%,0);opacity:1;pointer-events:auto}' +
    '.sheet iframe{width:100%;height:100%;border:0;display:block;background:#fff}' +
    '</style>' +
    '<button class="fab" type="button" aria-label="打开微信读书 Bash 面板" title="微信读书 Bash">✦</button>' +
    '<div class="sheet"><iframe title="微信读书 Bash" allow="clipboard-write"></iframe></div>';

  function mountLauncher() {
    if (!isTop || !document.body) return;
    if (document.getElementById(HOST_ID)) return;

    var host = document.createElement("div");
    host.id = HOST_ID;
    host.style.cssText = "position:fixed;inset:auto 0 0 auto;width:0;height:0;z-index:2147483647;";
    document.body.appendChild(host);

    var root = host.attachShadow ? host.attachShadow({ mode: "open" }) : host;
    root.innerHTML = LAUNCHER_HTML;

    var fab = root.querySelector(".fab");
    var sheet = root.querySelector(".sheet");
    var frame = root.querySelector("iframe");
    var open = false;

    function placeFab() {
      // 打开后把悬浮球挪到面板右上角上方，避开面板内容
      if (!open) {
        fab.style.bottom = "";
        return;
      }
      var r = sheet.getBoundingClientRect();
      var top = r && r.top ? r.top : Math.max(0, window.innerHeight - Math.min(window.innerHeight * 0.78, 640) - 10);
      var bottom = Math.max(8, window.innerHeight - top + 8);
      fab.style.bottom = bottom + "px";
    }

    function setOpen(next) {
      open = !!next;
      if (open && !frame.src) {
        try {
          frame.src = chrome.runtime.getURL("popup.html");
        } catch (e) {
          frame.src = "popup.html";
        }
      }
      sheet.classList.toggle("open", open);
      fab.classList.toggle("open", open);
      fab.textContent = open ? "✕" : "✦";
      placeFab();
    }

    fab.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(!open);
    });
    window.addEventListener("resize", function () {
      if (open) placeFab();
    });
  }

  if (isTop) {
    if (!ensurePcVersion()) {
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", mountLauncher, { once: true });
      } else {
        mountLauncher();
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
