/*
 * 页面主世界（MAIN world）钩子（iOS Safari 版）：
 * 0. 把主世界里的 navigator 伪装成桌面 Safari（UA / appVersion / platform / maxTouchPoints），
 *    让微信读书首页 / 渲染成电脑版（配合 manifest 的 declarativeNetRequest 规则改请求头 UA）；
 * 1. 记录页面真正发出的 /web/book/read 请求：url、method、页面 JS 设置的请求头（如 x-wrpa-0）、请求体；
 * 2. 读取响应 JSON 的 succ 与是否带 synckey；
 * 3. 通过 window.postMessage 交给 content.js，再转发给后台。
 *
 * Cookie 不在这里读（页面 JS 读不到 HttpOnly）；由后台用 chrome.cookies（iOS 18+ 可读
 * HttpOnly 的 wr_vid / wr_rt / wr_skey）补齐。若后台拿不到 webRequest（iOS 18.4 以下），
 * 这里提供的请求信息就是生成 Bash 的数据来源。
 */
(function () {
  "use strict";

  // 微信读书用 UA 区分手机版 / 电脑版：手机 UA 打开 / 首页顶部是「下载微信读书APP」的移动版，
  // 桌面 UA 才是带「登录」的电脑版首页。主世界与页面脚本同一上下文，改这里页面脚本读到的就是桌面 UA。
  // 请求头 UA 由 manifest 里 declarativeNetRequest 的 modifyHeaders 规则同步改成同一个值。
  var DESKTOP_UA =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15";

  function overrideNavigator() {
    try {
      if (typeof Navigator === "undefined" || !Navigator.prototype) return;
      var proto = Navigator.prototype;
      var props = {
        userAgent: DESKTOP_UA,
        appVersion: DESKTOP_UA.replace(/^Mozilla\//, ""),
        platform: "MacIntel",
        maxTouchPoints: 0,
      };
      Object.keys(props).forEach(function (key) {
        var value = props[key];
        try {
          Object.defineProperty(proto, key, {
            configurable: true,
            get: function () {
              return value;
            },
          });
        } catch (e) {}
      });
    } catch (e) {}
  }
  overrideNavigator();

  var MARK = "__wxreadBashExtHookV2";
  if (window[MARK]) return;
  window[MARK] = true;

  var READ_PATH = "/web/book/read";

  function absUrl(u) {
    try {
      return new URL(String(u), location.href).href;
    } catch (e) {
      return String(u || "");
    }
  }

  function isRead(url) {
    return typeof url === "string" && url.indexOf(READ_PATH) !== -1;
  }

  function headersToArray(h) {
    var out = [];
    if (!h) return out;
    try {
      if (typeof Headers !== "undefined" && h instanceof Headers) {
        h.forEach(function (v, k) {
          out.push({ name: String(k), value: String(v) });
        });
      } else if (Array.isArray(h)) {
        for (var i = 0; i < h.length; i++) {
          if (h[i] && h[i].length >= 2) {
            out.push({ name: String(h[i][0]), value: String(h[i][1]) });
          }
        }
      } else if (typeof h === "object") {
        for (var k in h) {
          if (Object.prototype.hasOwnProperty.call(h, k)) {
            out.push({ name: String(k), value: String(h[k]) });
          }
        }
      }
    } catch (e) {}
    return out;
  }

  function post(payload) {
    try {
      var msg = { __wxreadBashExt: true, kind: "pageRead" };
      for (var k in payload) {
        if (Object.prototype.hasOwnProperty.call(payload, k)) msg[k] = payload[k];
      }
      window.postMessage(msg, "*");
    } catch (e) {}
  }

  function reportComplete(req, data, status) {
    var payload = {
      req: {
        url: req.url,
        method: req.method,
        headers: req.headers,
        body: req.body || "",
      },
      succ: data && data.succ,
      hasSynckey: !!(data && data.synckey !== null && data.synckey !== undefined),
      status: status || 0,
      time: Date.now(),
    };
    if (req._bodyPromise) {
      req._bodyPromise
        .then(function (b) {
          payload.req.body = b || "";
        })
        .catch(function () {})
        .then(function () {
          post(payload);
        });
    } else {
      post(payload);
    }
  }

  // ---- fetch ----
  if (typeof window.fetch === "function") {
    var origFetch = window.fetch;
    window.fetch = function (input, init) {
      var req = null;
      try {
        var url = "";
        if (typeof input === "string") url = absUrl(input);
        else if (input && typeof input.url === "string") url = absUrl(input.url);
        else if (typeof URL !== "undefined" && input instanceof URL) url = absUrl(input.href);

        if (isRead(url)) {
          var method = (init && init.method) || (input && input.method) || "GET";
          var headers = [];
          if (input && typeof input !== "string" && input.headers) {
            headers = headers.concat(headersToArray(input.headers));
          }
          if (init && init.headers) {
            headers = headers.concat(headersToArray(init.headers));
          }
          var body = "";
          if (init && typeof init.body === "string") body = init.body;
          req = {
            url: url,
            method: String(method).toUpperCase(),
            headers: headers,
            body: body,
          };
          if (!body && input && typeof input !== "string" && typeof input.clone === "function") {
            try {
              req._bodyPromise = input.clone().text();
            } catch (e) {}
          }
        }
      } catch (e) {
        req = null;
      }

      var promise = origFetch.apply(this, arguments);

      if (req) {
        try {
          promise
            .then(function (res) {
              try {
                res
                  .clone()
                  .json()
                  .then(function (data) {
                    reportComplete(req, data, res.status);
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
    var origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
    var origSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function (method, url) {
      try {
        this.__wxreadReq = {
          url: absUrl(url),
          method: String(method || "GET").toUpperCase(),
          headers: [],
          body: "",
        };
      } catch (e) {}
      return origOpen.apply(this, arguments);
    };

    XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
      try {
        if (this.__wxreadReq) {
          this.__wxreadReq.headers.push({ name: String(name), value: String(value) });
        }
      } catch (e) {}
      return origSetHeader.apply(this, arguments);
    };

    XMLHttpRequest.prototype.send = function (body) {
      try {
        var req = this.__wxreadReq;
        if (req && isRead(req.url)) {
          if (typeof body === "string") req.body = body;
          var xhr = this;
          xhr.addEventListener("load", function () {
            try {
              var data = JSON.parse(xhr.responseText);
              reportComplete(req, data, xhr.status);
            } catch (e) {}
          });
        }
      } catch (e) {}
      return origSend.apply(this, arguments);
    };
  }
})();
