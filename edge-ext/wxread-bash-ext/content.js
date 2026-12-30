/*
 * 隔离世界内容脚本：接收 page-hook.js 发来的响应信息，转交后台 service worker。
 */
(function () {
  "use strict";

  window.addEventListener("message", function (event) {
    if (event.source !== window) return;
    var d = event.data;
    if (!d || d.__wxreadBashExt !== true) return;
    if (d.kind !== "readResponse") return;

    try {
      var p = chrome.runtime.sendMessage({
        type: "readResponse",
        succ: d.succ,
        hasSynckey: !!d.hasSynckey,
        time: d.time || Date.now(),
      });
      if (p && typeof p.catch === "function") p.catch(function () {});
    } catch (e) {}
  });
})();
