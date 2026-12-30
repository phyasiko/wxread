/*
 * 页面主世界（MAIN world）钩子：
 * 监听页面真正发出的 /web/book/read 请求的响应，把 succ / 是否带 synckey
 * 通过 window.postMessage 交给 content.js，再转发给后台。
 *
 * 注意：请求头（含 Cookie）不在这里读取——页面 JS 拿不到浏览器自动附加的
 * Cookie 头；请求头由后台 webRequest.onBeforeSendHeaders 捕获。
 */
(function () {
  "use strict";

  var MARK = "__wxreadBashExtHookV1";
  if (window[MARK]) return;
  window[MARK] = true;

  var READ_PATH = "/web/book/read";

  function report(data) {
    try {
      window.postMessage(
        {
          __wxreadBashExt: true,
          kind: "readResponse",
          succ: data && data.succ,
          hasSynckey: !!(data && data.synckey !== null && data.synckey !== undefined),
          time: Date.now(),
        },
        "*"
      );
    } catch (e) {}
  }

  // ---- fetch ----
  if (typeof window.fetch === "function") {
    var origFetch = window.fetch;
    window.fetch = function () {
      var args = arguments;
      var input = args[0];
      var url = typeof input === "string" ? input : (input && input.url) || "";

      var promise = origFetch.apply(this, args);

      if (url && url.indexOf(READ_PATH) !== -1) {
        try {
          promise
            .then(function (res) {
              try {
                res
                  .clone()
                  .json()
                  .then(function (data) {
                    report(data);
                  })
                  .catch(function () {});
              } catch (e) {}
              return res;
            })
            .catch(function () {});
        } catch (e) {}
      }
      return promise;
    };
  }

  // ---- XMLHttpRequest（axios 等基于 XHR 的请求）----
  if (typeof XMLHttpRequest !== "undefined") {
    var origOpen = XMLHttpRequest.prototype.open;
    var origSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function (method, url) {
      try {
        this.__wxreadReqUrl = typeof url === "string" ? url : String(url || "");
      } catch (e) {}
      return origOpen.apply(this, arguments);
    };

    XMLHttpRequest.prototype.send = function () {
      try {
        var u = this.__wxreadReqUrl || "";
        if (u.indexOf(READ_PATH) !== -1) {
          var xhr = this;
          xhr.addEventListener("load", function () {
            try {
              var data = JSON.parse(xhr.responseText);
              report(data);
            } catch (e) {}
          });
        }
      } catch (e) {}
      return origSend.apply(this, arguments);
    };
  }
})();
