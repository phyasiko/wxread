/*
 * 隔离世界内容脚本（iOS Safari 版）：
 * 1. 接收 page-hook.js 发来的阅读请求 + 响应信息，附上页面 URL / UA / 语言 /
 *    非 HttpOnly Cookie（document.cookie 兜底），转发给后台 service worker；
 * 2. 后台在自动获取流程中返回下一跳地址时，在当前标签页内直接跳转（不依赖后台
 *    定时器，避免 iOS 后台 service worker 被挂起后流程卡住）；
 * 3. 每次页面加载后询问后台是否正在等待本页，并在后台给出的 deadline 到点时
 *    上报超时（同样用页面里的计时器兜底）；
 * 4. 仅在微信读书电脑版界面（/web、/web/... 路径）右下角注入液态玻璃悬浮球（同时显示自动获取/监听状态），
 *    点开在 Shadow DOM 内渲染面板（复用 popup.html/css/js），不用 iframe（iOS Safari 嵌套扩展页面会崩溃）；
 *    面板外有一层透明遮罩，点遮罩关闭面板；其他页面不显示悬浮球；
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
  var BACKDROP_ID = HOST_ID + "-backdrop";
  var panelOpen = false;
  var panelMounted = false;
  var panelTimer = null;

  // 悬浮球状态：idle（待机）/ listening（监听中）/ auto（自动获取中）/ done（已完成）/ error（失败）
  var launcherState = { kind: "idle", text: "", sub: "" };
  // 自动流程成功后，悬浮球上的绿色提示保留一会儿再回到待机
  var launcherDoneTimer = null;
  var launcherDoneKey = "";

  // 悬浮球与其容器独立一个 shadow root：点一下开合面板；同时是状态显示器
  var FAB_HTML =
    '<style>' +
    '.fab{position:fixed;right:calc(14px + env(safe-area-inset-right));bottom:calc(92px + env(safe-area-inset-bottom));' +
    'min-width:46px;height:46px;margin:0;padding:0 8px;box-sizing:border-box;border-radius:999px;border:1px solid rgba(255,255,255,.62);' +
    'background:rgba(255,255,255,.42);-webkit-backdrop-filter:blur(22px) saturate(180%);backdrop-filter:blur(22px) saturate(180%);' +
    'box-shadow:0 8px 24px rgba(0,0,0,.22),inset 0 1px 0 rgba(255,255,255,.72);color:#1c1c1e;' +
    'font:600 12px/1.15 -apple-system,"SF Pro Text","PingFang SC",sans-serif;display:flex;align-items:center;justify-content:center;' +
    'gap:5px;white-space:nowrap;cursor:pointer;-webkit-tap-highlight-color:transparent;' +
    'transition:transform .16s ease,background .16s ease,color .16s ease;z-index:2147483647}' +
    '.fab:active{transform:scale(.94)}' +
    '.fab.open{background:rgba(255,255,255,.88)}' +
    '.fab .dot{width:9px;height:9px;border-radius:50%;background:#8a8a8a;flex:0 0 auto}' +
    '.fab .tt{display:none;font-size:12px;font-weight:600;line-height:1}' +
    '.fab .t{font-size:14px;font-weight:700;line-height:1}' +
    '.fab.has-text{padding:0 12px 0 9px}' +
    '.fab.has-text .t{display:none}' +
    '.fab.has-text .tt{display:inline}' +
    '.fab[data-kind="listening"] .dot{background:#1f9d55}' +
    '.fab[data-kind="auto"] .dot{background:#2f7fd8;animation:pulse 1.2s ease-in-out infinite}' +
    '.fab[data-kind="done"] .dot{background:#1f9d55}' +
    '.fab[data-kind="done"]{background:rgba(210,244,224,.92)}' +
    '.fab[data-kind="error"] .dot{background:#c4314b}' +
    '.fab[data-kind="error"]{background:rgba(250,224,229,.94)}' +
    '@keyframes pulse{0%,100%{opacity:1}50%{opacity:.35}}' +
    '</style>' +
    '<button class="fab" type="button" data-kind="idle" aria-label="打开微信读书 Bash 面板" title="微信读书 Bash">' +
    '<span class="dot" aria-hidden="true"></span><span class="t">✦</span><span class="tt"></span></button>';

  // 面板容器：定位在屏幕底部，内部是独立的 shadow root，避免被页面样式污染
  function createPanelHost() {
    var host = document.createElement("div");
    host.id = HOST_ID + "-panel";
    // 用 inset + margin auto 居中，避免 transform/百分比在 iOS 地址栏伸缩时反复重排
    host.style.cssText =
      "position:fixed;left:0;right:0;bottom:calc(8px + env(safe-area-inset-bottom));" +
      "width:calc(100vw - 16px);max-width:430px;height:64vh;max-height:640px;" +
      "margin:0 auto;border-radius:22px;overflow:hidden;touch-action:pan-y;" +
      "box-shadow:0 18px 50px rgba(0,0,0,.32);background:#fff;z-index:2147483646;display:none;";
    host.style.display = "block";
    return host;
  }

  // 透明遮罩：点它关闭面板；同时吞掉遮罩上的滚动，防止拖动面板/背景时带着网页一起滚
  function createBackdrop() {
    var b = document.createElement("div");
    b.id = BACKDROP_ID;
    b.style.cssText =
      "position:fixed;inset:0;width:100vw;height:100vh;background:transparent;" +
      "z-index:2147483645;display:none;touch-action:none;overscroll-behavior:contain;" +
      "-webkit-tap-highlight-color:transparent;";
    b.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      setPanelOpen(false);
    });
    // 遮罩上禁止滚动穿透
    b.addEventListener(
      "touchmove",
      function (e) {
        e.preventDefault();
      },
      { passive: false }
    );
    return b;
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

        // 面板内部滚动到边界时不要把滚动传给页面（iOS 上橡皮筋效果会带着网页一起动）
        var lastTouchY = null;
        root.addEventListener(
          "touchstart",
          function (e) {
            lastTouchY = e.touches && e.touches[0] ? e.touches[0].clientY : null;
          },
          { passive: true }
        );
        root.addEventListener(
          "touchmove",
          function (e) {
            if (!e.touches || e.touches.length !== 1) return;
            var y = e.touches[0].clientY;
            var dy = lastTouchY == null ? 0 : y - lastTouchY;
            lastTouchY = y;
            var t = e.target;
            var scroller = t && t.closest ? t.closest(".content") : null;
            if (!scroller) {
              e.preventDefault();
              return;
            }
            var atTop = scroller.scrollTop <= 0;
            var atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
            if ((atTop && dy > 0) || (atBottom && dy < 0)) e.preventDefault();
          },
          { passive: false }
        );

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

  // 面板打开时锁住页面滚动：iOS 上手指在面板里拖动，滚动会“穿透”给背后的网页
  var lockedScroll = null;

  function lockPageScroll(on) {
    if (on) {
      if (lockedScroll) return;
      lockedScroll = { y: window.pageYOffset || window.scrollY || 0 };
      var style = document.createElement("style");
      style.id = HOST_ID + "-lock";
      // 只锁 overflow，不能给 html/body 加 touch-action:none（会连带禁掉面板内 .content 的滚动）
      style.textContent = "html,body{overflow:hidden !important;overscroll-behavior:none !important;}";
      document.head.appendChild(style);
    } else {
      if (!lockedScroll) return;
      var st = document.getElementById(HOST_ID + "-lock");
      if (st) st.parentNode.removeChild(st);
      var y = lockedScroll.y;
      lockedScroll = null;
      try {
        window.scrollTo(0, y);
      } catch (e) {}
    }
  }

  var PANEL_OPEN_KEY = "__wxreadBashExtPanelOpen";

  function setPanelOpen(next, fromRestore) {
    panelOpen = !!next;
    if (!fromRestore) {
      try {
        if (panelOpen) sessionStorage.setItem(PANEL_OPEN_KEY, "1");
        else sessionStorage.removeItem(PANEL_OPEN_KEY);
      } catch (e) {}
    }
    if (panelOpen) mountPanel();
    var host = document.getElementById(HOST_ID + "-panel");
    if (host) host.style.display = panelOpen ? "block" : "none";
    var bd = document.getElementById(BACKDROP_ID);
    if (!bd && panelOpen) {
      bd = createBackdrop();
      document.body.appendChild(bd);
    }
    if (bd) bd.style.display = panelOpen ? "block" : "none";
    var fabRoot = document.getElementById(HOST_ID);
    if (fabRoot && fabRoot.shadowRoot) {
      var btn = fabRoot.shadowRoot.querySelector(".fab");
      if (btn) btn.classList.toggle("open", panelOpen);
    }
    lockPageScroll(panelOpen);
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
    // 首次挂载后立刻按当前状态刷新一次（比如刷新页面后自动流程还在进行）
    refreshLauncherState();
    startLauncherPoll();

    // 自动获取会刷新页面（跳到下一阅读页）：若用户在流程中开着面板，刷新后自动恢复
    send({ type: "state" }).then(function (st) {
      if (!st || !st.auto || st.auto.done) return;
      var want = false;
      try {
        want = sessionStorage.getItem(PANEL_OPEN_KEY) === "1";
      } catch (e) {}
      if (want && !panelOpen) setPanelOpen(true, true);
    });
  }

  /* ---------- 悬浮球状态显示（自动获取/监听进行中也能看到进度） ---------- */

  function launcherBusyText(st) {
    var a = st && st.auto;
    if (a && !a.done) {
      var total = a.total || 3;
      var n = Math.min((a.index || 0) + 1, total);
      if (a.phase === "navigating") return "打开 " + n + "/" + total;
      if (a.phase === "success") return "已捕 " + n + "/" + total;
      return "等待 " + n + "/" + total;
    }
    return "";
  }

  function applyLauncherState(st) {
    var rootEl = document.getElementById(HOST_ID);
    var btn = rootEl && rootEl.shadowRoot && rootEl.shadowRoot.querySelector(".fab");
    if (!btn) return;
    var tt = btn.querySelector(".tt");
    var kind = "idle";
    var text = "";
    var a = st && st.auto;
    var capturing = !!(st && st.capturing);

    if (a && a.done && !a.error) {
      kind = "done";
      text = "完成";
    } else if (a && a.error) {
      kind = "error";
      text = "失败";
    } else if (a && !a.done && capturing) {
      kind = "auto";
      text = launcherBusyText(st) || "获取中";
    } else if (capturing) {
      kind = "listening";
      text = "监听中";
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
    btn.classList.toggle("has-text", !!text);
    if (tt) tt.textContent = text;
    btn.setAttribute("aria-label", text ? "微信读书 Bash：" + text : "打开微信读书 Bash 面板");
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
      // 不在微信读书界面：收起并移除悬浮球 + 面板/遮罩/滚动锁
      if (panelOpen) setPanelOpen(false);
      var ph = document.getElementById(HOST_ID + "-panel");
      if (ph && ph.parentNode) ph.parentNode.removeChild(ph);
      var bk = document.getElementById(BACKDROP_ID);
      if (bk && bk.parentNode) bk.parentNode.removeChild(bk);
      if (host.parentNode) host.parentNode.removeChild(host);
      panelMounted = false; // 之后重新进入界面时可再次挂载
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
