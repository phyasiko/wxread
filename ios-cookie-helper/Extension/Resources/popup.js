(function () {
  "use strict";

  var api = (typeof browser !== "undefined" && browser.cookies) ? browser : (typeof chrome !== "undefined" ? chrome : null);
  var WEREAD_URL = "https://weread.qq.com/";
  var REQUIRED = ["wr_vid", "wr_rt"];
  var ROWS = [
    { key: "wr_vid", label: "wr_vid" },
    { key: "wr_rt", label: "wr_rt" },
    { key: "wr_skey", label: "wr_skey" }
  ];
  var TEMPLATE_KEYS = ["wr_vid", "wr_rt", "wr_skey", "wr_pf"];

  var cookieMap = new Map();
  var toastTimer = null;

  function $(id) { return document.getElementById(id); }

  function maskValue(v) {
    var s = String(v == null ? "" : v);
    if (!s) return "（空）";
    if (s.length <= 6) return s.slice(0, 2) + "…";
    return s.slice(0, 3) + "…" + s.slice(-3);
  }

  function showToast(text, isError) {
    var el = $("toast");
    if (!el) return;
    el.textContent = text;
    el.classList.toggle("is-error", !!isError);
    el.classList.add("show");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove("show"); }, 2200);
  }

  function getAllWith(details) {
    return api.cookies.getAll(details).then(function (list) {
      return Array.isArray(list) ? list : [];
    }, function () { return []; });
  }

  async function getAllCookieStores() {
    try {
      if (api.cookies.getAllCookieStores) {
        var stores = await api.cookies.getAllCookieStores();
        return Array.isArray(stores) ? stores : [];
      }
    } catch (e) {}
    return [];
  }

  function getNamedCookie(name, storeId) {
    var details = { url: WEREAD_URL, name: name };
    if (storeId) details.storeId = storeId;
    return api.cookies.get(details).then(function (c) {
      return c || null;
    }, function () { return null; });
  }

  async function readCookies() {
    if (!api || !api.cookies) throw new Error("cookies API 不可用");
    var all = [];
    var stores = await getAllCookieStores();
    for (var i = 0; i < stores.length; i++) {
      var sid = stores[i] && stores[i].id;
      var d = { url: WEREAD_URL };
      if (sid) d.storeId = sid;
      var list = await getAllWith(d);
      if (list.length) all = all.concat(list);
    }
    if (!all.length) all = await getAllWith({ url: WEREAD_URL });
    if (!all.length) all = await getAllWith({ url: "https://weread.qq.com/web/reader/" });
    if (!all.length) all = await getAllWith({ domain: "weread.qq.com" });
    var map = new Map();
    for (var j = 0; j < all.length; j++) {
      var c = all[j];
      if (c && c.name && !map.has(c.name)) map.set(c.name, c);
    }
    // iOS 18 Safari 上 getAll 偶尔返回空：逐个用 cookies.get 兜底
    if (getAllMissing(map).length) {
      var storeIds = stores.length ? stores.map(function (s) { return s && s.id; }) : [null];
      for (var n = 0; n < TEMPLATE_KEYS.length; n++) {
        var key = TEMPLATE_KEYS[n];
        if (map.has(key)) continue;
        for (var m = 0; m < storeIds.length; m++) {
          var one = await getNamedCookie(key, storeIds[m]);
          if (one) { map.set(key, one); break; }
        }
      }
    }
    return map;
  }

  function getAllMissing(map) {
    var missing = [];
    for (var i = 0; i < TEMPLATE_KEYS.length; i++) {
      if (!map.has(TEMPLATE_KEYS[i])) missing.push(TEMPLATE_KEYS[i]);
    }
    if (!missing.length) return [];
    // wr_pf / wr_skey 缺失不算阻断，只关心必需的两个
    return REQUIRED.filter(function (k) { return !map.has(k); });
  }

  function buildRows() {
    var box = $("rows");
    box.textContent = "";
    ROWS.forEach(function (r) {
      var row = document.createElement("div");
      row.className = "row";
      var name = document.createElement("span");
      name.className = "row-name";
      name.textContent = r.label;
      var value = document.createElement("span");
      value.className = "row-value";
      var c = cookieMap.get(r.key);
      value.textContent = c ? maskValue(c.value) : "未读取";
      var chip = document.createElement("span");
      chip.className = "chip " + (c ? "ok" : "bad");
      chip.textContent = c ? "已读取" : "缺失";
      row.appendChild(name);
      row.appendChild(value);
      row.appendChild(chip);
      box.appendChild(row);
    });
  }

  function getMissing() {
    return REQUIRED.filter(function (k) { return !cookieMap.has(k); });
  }

  function render() {
    var missing = getMissing();
    var dot = $("dot");
    var hint = $("hint");
    var btn = $("btnCopy");
    buildRows();
    if (missing.length === 0) {
      dot.className = "dot is-ok";
      hint.className = "hint";
      hint.textContent = "登录态 Cookie 已就绪（共 " + cookieMap.size + " 个 Cookie），可复制模板。";
      btn.disabled = false;
    } else if (cookieMap.size === 0) {
      dot.className = "dot is-bad";
      hint.className = "hint is-bad";
      hint.textContent = "没有读到 weread.qq.com 的 Cookie。请先在 Safari 打开并登录 weread.qq.com，再点 ↻ 重新读取。";
      btn.disabled = true;
    } else {
      dot.className = "dot is-bad";
      hint.className = "hint is-bad";
      hint.textContent = "缺少 " + missing.join(" / ") + "。请先在 Safari 登录 weread.qq.com（微信扫码），再点 ↻ 重新读取。";
      btn.disabled = true;
    }
  }

  async function refresh() {
    try {
      cookieMap = await readCookies();
    } catch (e) {
      cookieMap = new Map();
    }
    render();
  }

  function buildTemplate() {
    var parts = [];
    TEMPLATE_KEYS.forEach(function (k) {
      var c = cookieMap.get(k);
      if (c && c.value) parts.push(k + "=" + c.value);
    });
    return parts.join("; ");
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) {}
    try {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.top = "-1000px";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch (e) {
      return false;
    }
  }

  async function onCopy() {
    if (getMissing().length) {
      showToast("缺少 wr_vid / wr_rt，请先登录后重试", true);
      return;
    }
    var ok = await copyText(buildTemplate());
    if (ok) showToast("已复制模板，粘贴到脚本模板框即可", false);
    else showToast("复制失败，请重试", true);
  }

  document.addEventListener("DOMContentLoaded", function () {
    $("btnReload").addEventListener("click", function () { refresh(); });
    $("btnCopy").addEventListener("click", function () { onCopy(); });
    refresh();
  });
})();
