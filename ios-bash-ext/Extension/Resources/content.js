/*
 * 隔离世界内容脚本（iOS Safari 版）：
 * 1. 接收 page-hook.js 发来的阅读请求 + 响应信息，附上页面 URL / UA / 语言 /
 *    非 HttpOnly Cookie（document.cookie 兜底），转发给后台 service worker；
 * 2. 后台在自动获取流程中返回下一跳地址时，在当前标签页内直接跳转（不依赖后台
 *    定时器，避免 iOS 后台 service worker 被挂起后流程卡住）；
 * 3. 每次页面加载后询问后台是否正在等待本页，并在后台给出的 deadline 到点时
 *    上报超时（同样用页面里的计时器兜底）；
 * 4. 仅在微信读书电脑版界面（/web、/web/... 路径）右下角注入液态玻璃悬浮球（同时显示自动获取进度/完成状态），
 *    点一下经由后台调 chrome.action.openPopup() 直接弹出 Safari 原生的扩展弹窗（popup.html）；
 *    仅当系统不支持/openPopup 被拒绝时，回退到 Shadow DOM 内渲染的页内面板（带透明遮罩，点遮罩关闭）；
 *    其他页面不显示悬浮球；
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
  // content script 不能直接调 action API，必须经由 background；失败时回调 false 由调用方兜底。
  function openActionPopup(cb) {
    send({ type: "openActionPopup" }).then(function (res) {
      cb(!!(res && res.ok));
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

  // 悬浮球使用「液态玻璃」样式（用户提供的 #vgl-btn 参考样式）：
  // 56px 正圆、半透明玻璃底 + 高光、按下缩放 .88；同时作为状态显示器（1/2/3、完成变绿、失败变红）。
  // 点一下由后台调 chrome.action.openPopup() 直接弹出 Safari 原生扩展弹窗（popup.html）；
  // 仅当系统不支持/被拒绝时才回退到页内面板。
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

  // 面板打开时锁住页面滚动：iOS 上单给 html/body 设 overflow:hidden 拦不住页面滚动，
  // 这里把 body 固定在当前滚动位置（position:fixed + top:-y），关闭时再恢复并滚回原位。
  // 不要动 touchmove/preventDefault —— 那会连带把面板内 .content 的滚动也禁掉。
  var lockedScroll = null;

  function lockPageScroll(on) {
    if (on) {
      if (lockedScroll) return;
      var y = window.pageYOffset || window.scrollY || 0;
      lockedScroll = { y: y };
      var style = document.createElement("style");
      style.id = HOST_ID + "-lock";
      style.textContent =
        "html,body{overflow:hidden !important;}" +
        "body{position:fixed !important;top:-" + y + "px !important;left:0 !important;right:0 !important;width:100% !important;}";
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
      // 点一下直接呼出 Safari 原生扩展弹窗（popup.html）；拿不到/被系统拒绝时才回退到页内面板
      openActionPopup(function (ok) {
        if (!ok) setPanelOpen(!panelOpen);
      });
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

  // App「获取链接设置」保存后会用 https://weread.qq.com/web/shelf#wxread-urls=<base64url(JSON数组)>
  // 打开 Safari，这里把配置转交给后台保存（不用 App Group，未签名侧载也一定能通）
  function applyUrlHandoffFromHash() {
    if (!isTop) return;
    var h = "";
    try {
      h = String(location.hash || "");
    } catch (e) {
      return;
    }
    var m = h.match(/wxread-urls=([A-Za-z0-9\-_]+)/);
    if (!m) return;
    var urls = null;
    try {
      var b64 = m[1].replace(/-/g, "+").replace(/_/g, "/");
      while (b64.length % 4) b64 += "=";
      var bin = atob(b64);
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      var json = typeof TextDecoder !== "undefined" ? new TextDecoder("utf-8").decode(bytes) : decodeURIComponent(escape(bin));
      urls = JSON.parse(json);
    } catch (e) {
      urls = null;
    }
    if (!urls || Object.prototype.toString.call(urls) !== "[object Array]") return;
    send({ type: "setAutoUrls", urls: urls }).then(function () {
      // 清掉 hash，避免刷新 / 转发链接时反复应用旧配置
      try {
        history.replaceState(null, "", location.pathname + location.search);
      } catch (e) {}
    });
  }

  if (isTop) {
    applyUrlHandoffFromHash();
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
