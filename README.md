# wxread 扩展集合

本分支集中存放三个扩展；微信读书打卡脚本仍在 `main` 分支。

| 目录 | 说明 | 构建 |
| --- | --- | --- |
| `edge-ext/` | Edge / Chromium 浏览器扩展加密包（`wxread-bash-ext-encrypted.zip`） | 无需构建 |
| `ios-bash-ext/` | iOS Safari 扩展 Build Bash（捕获阅读请求生成 curl） | `.github/workflows/build-ios-bash-ext.yml` |
| `ios-cookie-helper/` | iOS Safari 扩展 微信读书 Cookie 助手 | `.github/workflows/build-ios-cookie-helper.yml` |

- 两个 iOS 构建工作流改为在 `extensions` 分支按目录变化触发，也可在 Actions 页面 `workflow_dispatch` 手动触发。
- `ios-bash-ext/BuildBash.ipa` 为历史留存的未签名 IPA。
