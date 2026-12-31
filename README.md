# wxread 扩展集合

本分支集中存放两个扩展；微信读书打卡脚本仍在 `main` 分支。

| 目录 | 说明 | 构建 |
| --- | --- | --- |
| `edge-ext/` | Edge / Chromium 浏览器扩展源码（`wxread-bash-ext/`）及无密码压缩包 `wxread-bash-ext.zip` | 无需构建 |
| `ios-buildbash/` | iOS Safari 扩展 Build Bash（捕获阅读请求生成 curl） | `.github/workflows/build-ios-bash-ext.yml` |

- iOS 构建工作流在 `buildbash` 分支按 `ios-buildbash/**` 变化触发，也可在 Actions 页面 `workflow_dispatch` 手动触发。
- `ios-buildbash/BuildBash-1.3.ipa.zip`：Build Bash 1.3 未签名 IPA（`WxreadBashExt-unsigned.ipa`，SHA-256 `0334598763135342b554cf7f39f1a1a5d6a02347c5b528ad61227a5424b89f1a`）的压缩包，解压后自签安装。
- `ios-buildbash/BuildBash.ipa`：历史留存的旧版未签名 IPA。
