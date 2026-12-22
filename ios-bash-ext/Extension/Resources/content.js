/*
 * 隔离世界内容脚本（iOS Safari 版）：
 * 1. 接收 page-hook.js 发来的阅读请求 + 响应信息，附上页面 URL / UA / 语言 /
 *    非 HttpOnly Cookie（document.cookie 兜底），转发给后台 service worker；
 * 2. 后台在自动获取流程中返回下一跳地址时，在当前标签页内直接跳转（不依赖后台
 *    定时器，避免 iOS 后台 service worker 被挂起后流程卡住）；
 * 3. 每次页面加载后询问后台是否正在等待本页，并在后台给出的 deadline 到点时
 *    上报超时（同样用页面里的计时器兜底）；
 * 4. 仅在微信读书电脑版界面（/web、/web/... 路径）右下角注入液态玻璃悬浮球，点开在 Shadow DOM 内
 *    渲染面板（复用 popup.html/css/js），不用 iframe（iOS Safari 嵌套扩展页面会崩溃），点页面其他地方
 *    也不会被收起；其他页面不显示悬浮球；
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

  /* ---------- 悬浮球 + 页内面板（不使用 iframe，避免 iOS Safari 崩溃） ---------- */

  var HOST_ID = "wxread-bash-ext-host";
  var panelOpen = false;
  var panelMounted = false;
  var panelTimer = null;

  // 悬浮球与其容器独立一个 shadow root，只做“点开/收起”，不带任何其他功能
  var FAB_HTML =
    '<style>' +
    '.fab{position:fixed;right:calc(14px + env(safe-area-inset-right));bottom:calc(92px + env(safe-area-inset-bottom));' +
    'width:46px;height:46px;margin:0;padding:0;border-radius:50%;border:1px solid rgba(255,255,255,.62);' +
    'background:rgba(255,255,255,.3);-webkit-backdrop-filter:blur(22px) saturate(180%);backdrop-filter:blur(22px) saturate(180%);' +
    'box-shadow:0 8px 24px rgba(0,0,0,.22),inset 0 1px 0 rgba(255,255,255,.72);color:#1c1c1e;' +
    'font:600 19px/1 -apple-system,"SF Pro Text","PingFang SC",sans-serif;display:flex;align-items:center;justify-content:center;' +
    'cursor:pointer;-webkit-tap-highlight-color:transparent;transition:transform .16s ease,background .16s ease;z-index:2147483647}' +
    '.fab:active{transform:scale(.94)}' +
    '.fab.open{background:rgba(255,255,255,.82);font-size:15px;font-weight:700}' +
    '</style>' +
    '<button class="fab" type="button" aria-label="打开微信读书 Bash 面板" title="微信读书 Bash">✦</button>';

  // 面板容器：定位在屏幕底部，内部是独立的 shadow root，避免被页面样式污染
  function createPanelHost() {
    var host = document.createElement("div");
    host.id = HOST_ID + "-panel";
    host.style.cssText =
      "position:fixed;left:50%;bottom:calc(8px + env(safe-area-inset-bottom));" +
      "width:min(calc(100vw - 16px),430px);height:min(78dvh,640px);" +
      "transform:translateX(-50%);border-radius:22px;overflow:hidden;" +
      "box-shadow:0 18px 50px rgba(0,0,0,.32);background:#fff;z-index:2147483646;display:none;";
    host.style.display = "block";
    return host;
  }

  // 把 popup.css 里针对 html/body/:root 的样式改写到 shadow root 内
  function scopeCss(css) {
    // shadow root 内没有 html/body 视口高度，整个面板高度由宿主容器决定
    return css
      .replace(/:root\b/g, ":host")
      .replace(/([},]\s*|\n\s*)html\s*,\s*\n?\s*body\s*\{/g, "$1.wx-panel-html,.wx-panel-body{")
      .replace(/([},]\s*|\n\s*)body\s*\{/g, "$1.wx-panel-body{")
      .replace(/height:\s*100vh;/g, "height:100%;")
      .replace(/height:\s*100dvh;/g, "height:100%;")
      .replace(/max-height:\s*100dvh;/g, "max-height:100%;");
  }

  function mountPanel() {
    if (panelMounted) return;
    panelMounted = true;
    var host = createPanelHost();
    document.body.appendChild(host);
    var root = host.attachShadow ? host.attachShadow({ mode: "open" }) : host;

    // shadow 内改不了宿主容器高度，面板本身用 100% 填满
    root.appendChild(document.createElement("style")).textContent =
      ":host{display:block;height:100%;overflow:hidden}";

    Promise.all([
      fetch(chrome.runtime.getURL("popup.html")).then(function (r) { return r.text(); }),
      fetch(chrome.runtime.getURL("popup.css")).then(function (r) { return r.text(); }),
      fetch(chrome.runtime.getURL("popup.js")).then(function (r) { return r.text(); }),
    ])
      .then(function (parts) {
        var html = parts[0] || "";
        var css = scopeCss(parts[1] || "");
        var js = parts[2] || "";
        // 取 popup.html 的 <body> 内容（去掉 script 标签，脚本单独注入）
        var bodyMatch = html.match(/<body[^>]*>([\s\S]*)<\/body>/i);
        var inner = bodyMatch ? bodyMatch[1] : html;
        inner = inner.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "");

        root.innerHTML =
          '<style>' + css + '</style>' +
          '<div class="wx-panel-html" style="height:100%"><div class="wx-panel-body"><div class="wx-panel-root">' +
          inner +
          '</div></div></div>';

        // 让 popup.js 的 $() 从 shadow root 取节点
        var prev = globalThis.__WXREAD_PANEL_ROOT__;
        globalThis.__WXREAD_PANEL_ROOT__ = root;
        try {
          // 在隔离世界直接执行 popup.js（它只用 chrome.runtime，不走 document.querySelector）
          (0, eval)(js);
        } catch (err) {
          // 忽略
        } finally {
          if (prev === undefined) delete globalThis.__WXREAD_PANEL_ROOT__;
          else globalThis.__WXREAD_PANEL_ROOT__ = prev;
        }
      })
      .catch(function () {});
  }

  function setPanelOpen(next) {
    panelOpen = !!next;
    if (panelOpen) mountPanel();
    var host = document.getElementById(HOST_ID + "-panel");
    if (host) host.style.display = panelOpen ? "block" : "none";
    var fabRoot = document.getElementById(HOST_ID);
    if (fabRoot && fabRoot.shadowRoot) {
      var btn = fabRoot.shadowRoot.querySelector(".fab");
      if (btn) {
        btn.classList.toggle("open", panelOpen);
        btn.textContent = panelOpen ? "✕" : "✦";
      }
    }
    // 浮球打开时挪到面板上沿上方，避免被面板内容遮挡
    var fabRootEl = document.getElementById(HOST_ID);
    var fabBtn = fabRootEl && fabRootEl.shadowRoot && fabRootEl.shadowRoot.querySelector(".fab");
    if (fabBtn) {
      if (panelOpen) {
        var ph = document.getElementById(HOST_ID + "-panel");
        var r = ph ? ph.getBoundingClientRect() : null;
        fabBtn.style.bottom = r ? (window.innerHeight - r.top + 10) + "px" : "";
      } else {
        fabBtn.style.bottom = "";
      }
    }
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
    fab.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      setPanelOpen(!panelOpen);
    });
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
      // 不在微信读书界面：收起并移除悬浮球
      if (panelOpen) setPanelOpen(false);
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
