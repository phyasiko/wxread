# push.py 支持 PushPlus、WxPusher、Telegram 的消息推送模块
import logging
import os
import time
from urllib.parse import quote

import requests

from config import PUSHPLUS_TOKEN, TELEGRAM_CHAT_ID, TELEGRAM_BOT_TOKEN, WXPUSHER_SPT

logger = logging.getLogger(__name__)

RETRY_ATTEMPTS = 3
RETRY_WAITS = (5, 15)


class PushNotification:
    def __init__(self):
        self.pushplus_url = "https://www.pushplus.plus/send"
        self.telegram_url = "https://api.telegram.org/bot{}/sendMessage"
        self.headers = {'Content-Type': 'application/json'}
        # 从环境变量获取代理设置，仅保留非空值
        self.proxies = {
            key: value
            for key, value in (
                ('http', os.getenv('http_proxy')),
                ('https', os.getenv('https_proxy')),
            )
            if value
        } or None
        self.wxpusher_simple_url = "https://wxpusher.zjiecode.com/api/send/message/{}/{}"

    @staticmethod
    def _wait(attempt):
        if attempt < RETRY_ATTEMPTS - 1:
            wait = RETRY_WAITS[min(attempt, len(RETRY_WAITS) - 1)]
            logger.info("⏳ %d 秒后重试推送...", wait)
            time.sleep(wait)

    def push_pushplus(self, content, token):
        """PushPlus 消息推送，检查响应体 code 判断是否成功"""
        payload = {
            "token": token,
            "title": "微信阅读推送...",
            "content": content,
        }
        for attempt in range(RETRY_ATTEMPTS):
            try:
                response = requests.post(
                    self.pushplus_url,
                    json=payload,
                    headers=self.headers,
                    timeout=15,
                )
                response.raise_for_status()
                body = response.json()
                if body.get("code") == 200:
                    logger.info("✅ PushPlus 推送成功")
                    return True
                logger.error("❌ PushPlus 推送失败：code=%s msg=%s", body.get("code"), body.get("msg"))
            except (requests.RequestException, ValueError) as exc:
                # 仅记录异常类型，避免日志泄露请求细节
                logger.error("❌ PushPlus 推送异常：%s", type(exc).__name__)
            self._wait(attempt)
        return False

    def push_telegram(self, content, bot_token, chat_id):
        """Telegram 消息推送，代理失败时自动尝试直连"""
        url = self.telegram_url.format(bot_token)
        payload = {"chat_id": chat_id, "text": content}

        for attempt in range(RETRY_ATTEMPTS):
            try:
                response = requests.post(url, json=payload, proxies=self.proxies, timeout=30)
                response.raise_for_status()
                if response.json().get("ok") is True:
                    logger.info("✅ Telegram 推送成功")
                    return True
                logger.error("❌ Telegram 推送失败：接口返回 ok=false")
            except (requests.RequestException, ValueError) as exc:
                logger.warning("⚠️ Telegram 发送失败（第 %d/%d 次，异常：%s），尝试直连重试",
                               attempt + 1, RETRY_ATTEMPTS, type(exc).__name__)
                try:
                    response = requests.post(url, json=payload, timeout=30)
                    response.raise_for_status()
                    if response.json().get("ok") is True:
                        logger.info("✅ Telegram 直连推送成功")
                        return True
                except (requests.RequestException, ValueError) as exc2:
                    logger.error("❌ Telegram 直连发送失败：%s", type(exc2).__name__)
            self._wait(attempt)
        return False

    def push_wxpusher(self, content, spt):
        """WxPusher 消息推送（极简方式）"""
        # 内容含中文 / 空格 / 换行，必须显式 URL 编码后再拼进路径
        url = self.wxpusher_simple_url.format(quote(spt, safe=""), quote(content, safe=""))
        for attempt in range(RETRY_ATTEMPTS):
            try:
                response = requests.get(url, timeout=15)
                response.raise_for_status()
                body = response.json()
                if body.get("code") == 1000:
                    logger.info("✅ WxPusher 推送成功")
                    return True
                logger.error("❌ WxPusher 推送失败：code=%s msg=%s", body.get("code"), body.get("msg"))
            except (requests.RequestException, ValueError) as exc:
                # 推送 URL 中包含 spt，日志只记录异常类型
                logger.error("❌ WxPusher 推送异常：%s", type(exc).__name__)
            self._wait(attempt)
        return False


def push(content, method):
    """统一推送接口，支持 PushPlus、Telegram 和 WxPusher；失败返回 False，不抛异常"""
    notifier = PushNotification()

    if method == "pushplus":
        return notifier.push_pushplus(content, PUSHPLUS_TOKEN)
    if method == "telegram":
        return notifier.push_telegram(content, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID)
    if method == "wxpusher":
        return notifier.push_wxpusher(content, WXPUSHER_SPT)

    logger.error("❌ 无效的通知渠道：%s，可选 pushplus、telegram 或 wxpusher", method)
    return False
