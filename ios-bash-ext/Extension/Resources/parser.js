/*
 * 与 wxread 项目 config.py:convert() 完全一致的解析规则。
 *
 * Python 原版：
 *   headers_temp  = re.findall(r"-H '([^:]+): ([^']+)'", curl_command)
 *   cookie_header = headers 中 k.lower() == 'cookie' 的值
 *   cookie_b      = re.search(r"-b '([^']+)'", curl_command)
 *   cookie_string = cookie_b 优先，否则 cookie_header
 *   cookies       = 按 "; " 切分，再按第一个 "=" 切 key / value 并 strip
 *   headers       = headers_temp 去掉 Cookie
 */
(function (root) {
  "use strict";

  function parseCurlBash(curlCommand) {
    const text = String(curlCommand || "");

    // 1. 提取 -H 'Name: Value'
    const headersTemp = {};
    const headerRe = /-H '([^:]+): ([^']+)'/g;
    let m;
    while ((m = headerRe.exec(text)) !== null) {
      headersTemp[m[1]] = m[2];
    }

    // 2. 找 Cookie 头（大小写不敏感）
    let cookieHeader = "";
    for (const k of Object.keys(headersTemp)) {
      if (k.toLowerCase() === "cookie") {
        cookieHeader = headersTemp[k];
        break;
      }
    }

    // 3. -b 优先于 -H Cookie
    const bMatch = text.match(/-b '([^']+)'/);
    const cookieString = bMatch ? bMatch[1] : cookieHeader;

    // 4. 解析 cookie 字符串
    const cookies = {};
    if (cookieString) {
      for (const part of cookieString.split("; ")) {
        const idx = part.indexOf("=");
        if (idx >= 0) {
          const key = part.slice(0, idx).trim();
          const value = part.slice(idx + 1).trim();
          cookies[key] = value;
        }
      }
    }

    // 5. 移除 headers 中的 Cookie
    const headers = {};
    for (const k of Object.keys(headersTemp)) {
      if (k.toLowerCase() !== "cookie") headers[k] = headersTemp[k];
    }

    return { headers, cookies };
  }

  root.WxreadBashParser = { parseCurlBash };
})(typeof globalThis !== "undefined" ? globalThis : self);
