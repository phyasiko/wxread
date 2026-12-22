/*
 * 隔离世界内容脚本（iOS Safari 版）：
 * 1. 接收 page-hook.js 发来的阅读请求 + 响应信息，附上页面 URL / UA / 语言 /
 *    非 HttpOnly Cookie（document.cookie 兜底），转发给后台 service worker；
 * 2. 后台在自动获取流程中返回下一跳地址时，在当前标签页内直接跳转（不依赖后台
 *    定时器，避免 iOS 后台 service worker 被挂起后流程卡住）；
 * 3. 每次页面加载后询问后台是否正在等待本页，并在后台给出的 deadline 到点时
 *    上报超时（同样用页面里的计时器兜底）。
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
