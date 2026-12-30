# 微信读书自动打卡（GitHub Actions 版）

基于 [findmover/wxread](https://github.com/findmover/wxread) 的思路整理，仅依赖 GitHub Actions 运行，**不需要 Docker 或服务器**。

## 功能

- **每日打卡**：每次运行阅读 12 次、每次间隔 30 秒，约 6 分钟，满足每日阅读 5 分钟的打卡要求（可用 `READ_NUM` 调整）。
- **双仓库备份**：两个仓库独立运行、错开时间，一个没跑成另一个仍能补上。
- **失败重试与告警**：请求自带超时与有限重试，失败会以非 0 退出码结束（Actions 标红），可选推送成功/失败通知。
- **定时防停用**：公开仓库连续 60 天无提交会被 GitHub 自动停用定时工作流，工作流每次运行会更新 `.github/heartbeat.txt` 并提交，保持定时任务持续生效。

## 定时说明

- 主仓库 `wxread`：每天 **00:17**（北京时间）
- 备用仓库 `wxread_y`：每天 **07:43**（北京时间）

两个仓库均避免整点调度高峰并错开时间。GitHub 的定时任务为尽力而为，可能因队列延迟数小时，双仓库错开可降低同一天都错过打卡的概率。

## 配置方法

1. 在微信读书网页版打开一本书并翻页，抓包获取 `https://weread.qq.com/web/book/read` 请求，复制为 Bash 格式（curl 命令）。
2. 进入仓库 **Settings → Secrets and variables → Actions**：
   - **Secrets**：
     - `WXREAD_CURL_BASH`：必填，上一步的完整 curl 命令。
     - `PUSH_METHOD`：可选，`pushplus` / `wxpusher` / `telegram` 三选一。
     - `PUSHPLUS_TOKEN`、`WXPUSHER_SPT`、`TELEGRAM_BOT_TOKEN`、`TELEGRAM_CHAT_ID`：按所选推送方式填写。
   - **Variables**：
     - `READ_NUM`：可选，每次运行阅读次数（每次约 30 秒），默认 12（约 6 分钟），有效范围 1~120，非数字回退 12。
3. 工作流使用了 `environment: AutoRead`。如果是在自己的仓库/ Fork 中使用，请在 **Settings → Environments** 创建名为 `AutoRead` 的环境，或删除工作流中的 `environment: AutoRead` 一行。
4. 在 **Actions** 页面选择工作流，点击 **Run workflow** 手动测试一次。

> 不要把 cookie 或任何 token 写进代码提交到仓库，只放在 GitHub Secrets 中。本仓库运行不需要任何 PAT；Secrets 只在 Actions 运行时注入，脚本日志只记录异常类型，不会输出 cookie、token 或请求 URL。

## 文件说明

| 文件 | 作用 |
| --- | --- |
| `main.py` | 主流程：刷新 cookie、循环发送阅读请求、重试与告警 |
| `config.py` | 从环境变量解析配置及 curl 中的 headers/cookies |
| `push.py` | PushPlus / WxPusher / Telegram 推送 |
| `requirements.txt` | Python 依赖（锁定版本） |
| `.github/workflows/deploy.yml` | GitHub Actions 定时任务 |

## 注意事项

- 脚本只能刷新 `wr_skey`；如果浏览器登录态/cookie 彻底失效，两个仓库会同时失败，需要重新抓包并更新 `WXREAD_CURL_BASH`。
- 微信读书接口字段可能变化，如连续失败请检查 Actions 日志。
- 公开仓库的 Actions 日志对所有人可见；脚本已避免输出 cookie、token 等敏感信息，也请不要在日志或提交中暴露抓包内容。
