# main.py 主逻辑：包括字段拼接、模拟请求
import hashlib
import json
import logging
import random
import sys
import time
import urllib.parse
from datetime import datetime
from zoneinfo import ZoneInfo

import requests

from config import READ_NUM, PUSH_METHOD, book, chapter, cookies, data, headers
from push import push

# 配置日志格式
logger = logging.getLogger(__name__)
logging.basicConfig(level=logging.INFO, format='%(asctime)s - %(levelname)-8s - %(message)s')

# 加密盐及其它默认值
KEY = "3c5c8717f3daf09iop3423zafeqoi"
COOKIE_DATA_VARIANTS = [
    {"rq": "%2Fweb%2Fbook%2Fread", "ql": False},
    {"rq": "%2Fweb%2Fbook%2Fread", "ql": True},
    {"rq": "%2Fweb%2Fbook%2Fread"},
]
READ_URL = "https://weread.qq.com/web/book/read"
RENEW_URL = "https://weread.qq.com/web/login/renewal"
FIX_SYNCKEY_URL = "https://weread.qq.com/web/book/chapterInfos"

REQUEST_TIMEOUT = 30          # 单次请求超时（秒）
MAX_REQUEST_ATTEMPTS = 3      # 单次请求遇到网络异常时的重试次数
MAX_READ_ATTEMPTS = 6         # 单次阅读遇到异常响应时的最大尝试次数
READ_INTERVAL = 30            # 每次阅读间隔（秒），对应 0.5 分钟


def encode_data(data):
    """数据编码"""
    return '&'.join(f"{k}={urllib.parse.quote(str(data[k]), safe='')}" for k in sorted(data.keys()))


def cal_hash(input_string):
    """计算哈希值"""
    _7032f5 = 0x15051505
    _cc1055 = _7032f5
    length = len(input_string)
    _19094e = length - 1

    while _19094e > 0:
        _7032f5 = 0x7fffffff & (_7032f5 ^ ord(input_string[_19094e]) << (length - _19094e) % 30)
        _cc1055 = 0x7fffffff & (_cc1055 ^ ord(input_string[_19094e - 1]) << _19094e % 30)
        _19094e -= 2

    return hex(_7032f5 + _cc1055)[2:].lower()


def request_json(url, payload):
    """POST JSON 并按响应解析为 dict；网络异常自动重试有限次数"""
    last_error = None
    for attempt in range(1, MAX_REQUEST_ATTEMPTS + 1):
        try:
            response = requests.post(
                url,
                headers=headers,
                cookies=cookies,
                data=json.dumps(payload, separators=(',', ':')),
                timeout=REQUEST_TIMEOUT,
            )
            response.raise_for_status()
            return response.json()
        except (requests.RequestException, ValueError) as exc:
            last_error = exc
            if attempt < MAX_REQUEST_ATTEMPTS:
                wait = 5 * attempt
                logger.warning("⚠️ 请求异常（第 %d/%d 次）：%s，%d 秒后重试", attempt, MAX_REQUEST_ATTEMPTS, type(exc).__name__, wait)
                time.sleep(wait)
    raise RuntimeError(f"请求失败：{type(last_error).__name__}")


def get_wr_skey():
    """刷新 cookie 密钥；轮换多套 renewal payload，优先从 response.cookies 取 wr_skey"""
    for attempt in range(1, MAX_REQUEST_ATTEMPTS + 1):
        for cookie_data in COOKIE_DATA_VARIANTS:
            try:
                response = requests.post(
                    RENEW_URL,
                    headers=headers,
                    cookies=cookies,
                    data=json.dumps(cookie_data, separators=(',', ':')),
                    timeout=REQUEST_TIMEOUT,
                )
                response.raise_for_status()
                # 优先从 response.cookies 读取，回退解析 Set-Cookie 头
                if 'wr_skey' in response.cookies:
                    return response.cookies['wr_skey'][:8]
                for cookie in response.headers.get('Set-Cookie', '').split(';'):
                    name, sep, value = cookie.partition('=')
                    if sep and name.strip() == "wr_skey" and value.strip():
                        return value.strip()[:8]
            except requests.RequestException as exc:
                logger.warning("⚠️ 刷新 cookie 请求异常（第 %d/%d 次）：%s", attempt, MAX_REQUEST_ATTEMPTS, type(exc).__name__)
        if attempt < MAX_REQUEST_ATTEMPTS:
            wait = 5 * attempt
            logger.warning("⚠️ 未获取到新密钥（第 %d/%d 次），%d 秒后重试", attempt, MAX_REQUEST_ATTEMPTS, wait)
            time.sleep(wait)
    return None


def fix_no_synckey():
    """尝试修复 synckey 缺失问题"""
    try:
        response = requests.post(
            FIX_SYNCKEY_URL,
            headers=headers,
            cookies=cookies,
            data=json.dumps({"bookIds": ["3300060341"]}, separators=(',', ':')),
            timeout=REQUEST_TIMEOUT,
        )
        response.raise_for_status()
    except requests.RequestException as exc:
        logger.warning("⚠️ 修复 synckey 请求失败：%s", type(exc).__name__)


def refresh_cookie():
    """刷新 cookie；失败时抛出异常，由主流程统一告警并退出"""
    logger.info("🍪 刷新 cookie")
    new_skey = get_wr_skey()
    if not new_skey:
        raise RuntimeError("无法获取新密钥，可能是 WXREAD_CURL_BASH 配置有误或 cookie 已失效")
    cookies['wr_skey'] = new_skey
    logger.info("✅ 密钥刷新成功")


def read_once(last_time):
    """构造并发送一次阅读请求，返回 (请求时间, 响应 dict)"""
    # 复制一份再改，避免把 config.data 这个模块级字典越改越脏
    payload = dict(data)
    payload.pop('s', None)
    payload['b'] = random.choice(book)
    payload['c'] = random.choice(chapter)
    this_time = int(time.time())
    payload['ct'] = this_time
    payload['rt'] = this_time - last_time
    payload['ts'] = int(this_time * 1000) + random.randint(0, 1000)
    payload['rn'] = random.randint(0, 1000)
    payload['sg'] = hashlib.sha256(f"{payload['ts']}{payload['rn']}{KEY}".encode()).hexdigest()
    payload['s'] = cal_hash(encode_data(payload))

    response_data = request_json(READ_URL, payload)
    return this_time, response_data


def run_reading():
    """执行完整阅读流程，返回本次约等于的阅读分钟数"""
    refresh_cookie()

    index = 1
    last_time = int(time.time()) - READ_INTERVAL
    while index <= READ_NUM:
        succeeded = False
        last_error = "未知错误"

        for attempt in range(1, MAX_READ_ATTEMPTS + 1):
            try:
                this_time, response_data = read_once(last_time)
            except RuntimeError as exc:
                last_error = str(exc)
                logger.warning("⚠️ 第 %d 次阅读请求失败（%d/%d）：%s", index, attempt, MAX_READ_ATTEMPTS, last_error)
                time.sleep(min(5 * attempt, 30))
                continue

            if not isinstance(response_data, dict):
                last_error = f"响应格式异常：{type(response_data).__name__}"
                logger.warning("⚠️ 第 %d 次阅读%s，准备重试", index, last_error)
                time.sleep(5)
                continue

            if response_data.get('succ') == 1 and response_data.get('synckey') is not None:
                last_time = this_time
                index += 1
                succeeded = True
                logger.info("✅ 阅读成功，进度：%d/%d，约 %.1f 分钟", index - 1, READ_NUM, (index - 1) * 0.5)
                break

            if response_data.get('succ') == 1:
                last_error = "响应缺少 synckey"
                logger.warning("⚠️ 第 %d 次阅读无 synckey，尝试修复（%d/%d）", index, attempt, MAX_READ_ATTEMPTS)
                fix_no_synckey()
                time.sleep(3)
                continue

            last_error = "接口返回失败(succ != 1)"
            logger.warning("⚠️ 第 %d 次阅读返回异常状态（%d/%d），尝试刷新 cookie", index, attempt, MAX_READ_ATTEMPTS)
            try:
                refresh_cookie()
            except RuntimeError as exc:
                last_error = str(exc)
                logger.error("❌ %s", last_error)
                break
            time.sleep(3)

        if not succeeded:
            raise RuntimeError(f"第 {index} 次阅读失败，已重试 {MAX_READ_ATTEMPTS} 次：{last_error}")

        # 最后一次成功后无需再等 30 秒
        if index <= READ_NUM:
            time.sleep(READ_INTERVAL)

    read_time = READ_NUM * 0.5
    logger.info("🎉 阅读脚本已完成！本次阅读 %d 次，约 %.1f 分钟", READ_NUM, read_time)
    return read_time


def notify(content):
    """推送消息，任何异常都不影响主流程结果"""
    if not PUSH_METHOD:
        return
    try:
        if not push(content, PUSH_METHOD):
            logger.warning("⚠️ 消息推送未成功")
    except Exception as exc:  # noqa: BLE001 - 推送失败不应覆盖主流程结果
        logger.warning("⚠️ 消息推送异常：%s", type(exc).__name__)


def now_str():
    return datetime.now(ZoneInfo("Asia/Shanghai")).strftime('%Y-%m-%d %H:%M:%S')


def main():
    try:
        read_time = run_reading()
    except Exception as exc:  # noqa: BLE001 - 记录失败、推送告警并以非 0 退出
        logger.exception("❌ 阅读脚本运行失败：%s", exc)
        if PUSH_METHOD:
            notify(
                "❌ 观潮阅读失败\n"
                "  - - - - - - - - - - - - - - - - - - - - - - - - - - - - -\n"
                f"  ✗ 失败原因：{exc}\n"
                f"  ✗ 触发时间：{now_str()}"
            )
        sys.exit(1)

    if PUSH_METHOD:
        message = (
            f"✨ 观潮\n"
            f"  - - - - - - - - - - - - - - - - - - - - - - - - - - - - -\n"
            f"  ✓ 阅读时长：{read_time} 分钟\n"
            f"  ✓ 推送时间：{now_str()}"
        )
        logger.info("⏱️ 开始推送...")
        notify(message)


if __name__ == "__main__":
    main()
