# config.py 自定义配置,包括阅读次数、推送token的填写
import os
import shlex

"""
可修改区域
默认使用本地值如果不存在从环境变量中获取值
"""

# 阅读次数允许范围：0/负数会让循环一次不执行却返回「成功」，过大则超出工作流超时
READ_NUM_MIN = 1
READ_NUM_MAX = 120


def _env_int(name, default):
    """读取整数环境变量，缺失或非法值回退默认值"""
    try:
        return int(os.getenv(name) or default)
    except (TypeError, ValueError):
        return default


# 阅读次数 默认 12 次（约 6 分钟，满足每日 5 分钟打卡），限制在 1~120 之间
READ_NUM = max(READ_NUM_MIN, min(_env_int('READ_NUM', 12), READ_NUM_MAX))
# 需要推送时可选，可选pushplus、wxpusher、telegram
PUSH_METHOD = "" or os.getenv('PUSH_METHOD')
# pushplus推送时需填
PUSHPLUS_TOKEN = "" or os.getenv("PUSHPLUS_TOKEN")
# telegram推送时需填
TELEGRAM_BOT_TOKEN = "" or os.getenv("TELEGRAM_BOT_TOKEN")
TELEGRAM_CHAT_ID = "" or os.getenv("TELEGRAM_CHAT_ID")
# wxpusher推送时需填
WXPUSHER_SPT = "" or os.getenv("WXPUSHER_SPT")
# read接口的bash命令，本地部署时可对应替换headers、cookies
curl_str = os.getenv('WXREAD_CURL_BASH')

# headers、cookies 均从 curl 命令中解析，不再内置示例值
headers, cookies = {}, {}


# 书籍
book = [
    "36d322f07186022636daa5e","6f932ec05dd9eb6f96f14b9","43f3229071984b9343f04a4","d7732ea0813ab7d58g0184b8",
    "3d03298058a9443d052d409","4fc328a0729350754fc56d4","a743220058a92aa746632c0","140329d0716ce81f140468e",
    "1d9321c0718ff5e11d9afe8","ff132750727dc0f6ff1f7b5","e8532a40719c4eb7e851cbe","9b13257072562b5c9b1c8d6"
]

# 章节
chapter = [
    "ecc32f3013eccbc87e4b62e","a87322c014a87ff679a21ea","e4d32d5015e4da3b7fbb1fa","16732dc0161679091c5aeb1",
    "8f132430178f14e45fce0f7","c9f326d018c9f0f895fb5e4","45c322601945c48cce2e120","d3d322001ad3d9446802347",
    "65132ca01b6512bd43d90e3","c20321001cc20ad4d76f5ae","c51323901dc51ce410c121b","aab325601eaab3238922e53",
    "9bf32f301f9bf31c7ff0a60","c7432af0210c74d97b01b1c","70e32fb021170efdf2eca12","6f4322302126f4922f45dec"
]

"""
建议保留区域|默认读三体，其它书籍自行测试时间是否增加
"""
data = {
    "appId": "wb182564874603h266381671",
    "b": "ce032b305a9bc1ce0b0dd2a",
    "c": "7f632b502707f6ffaa6bf2e",
    "ci": 27,
    "co": 389,
    "sm": "19聚会《三体》网友的聚会地点是一处僻静",
    "pr": 74,
    "rt": 15,
    "ts": 1744264311434,
    "rn": 466,
    "sg": "2b2ec618394b99deea35104168b86381da9f8946d4bc234e062fa320155409fb",
    "ct": 1744264311,
    "ps": "4ee326507a65a465g015fae",
    "pc": "aab32e207a65a466g010615",
    "s": "36cc0815"
}


def convert(curl_command):
    """提取 bash 接口中的 headers 与 cookies

    用 shlex 解析 curl 参数，兼容单引号 / 双引号、-H/--header、-b/--cookie、
    以及带反斜杠续行的多行 curl；Cookie 既可从 -b 也可从 -H 'Cookie: ...' 提取。
    """
    try:
        tokens = shlex.split(curl_command, posix=True)
    except ValueError:
        tokens = curl_command.split()

    headers = {}
    cookie_string = ""
    i = 0
    while i < len(tokens):
        tok = tokens[i]
        val = tokens[i + 1] if i + 1 < len(tokens) else ""
        if tok in ("-H", "--header"):
            if ":" in val:
                key, value = val.split(":", 1)
                key, value = key.strip(), value.strip()
                if key.lower() == "cookie":
                    if not cookie_string:
                        cookie_string = value
                elif key:
                    headers[key] = value
            i += 2
            continue
        if tok in ("-b", "--cookie"):
            cookie_string = val
            i += 2
            continue
        i += 1

    cookies = {}
    if cookie_string:
        for cookie in cookie_string.split(";"):
            if "=" in cookie:
                key, value = cookie.split("=", 1)
                if key.strip():
                    cookies[key.strip()] = value.strip()

    return headers, cookies


if not curl_str:
    raise RuntimeError("缺少环境变量 WXREAD_CURL_BASH，请在仓库 Secrets 中配置抓包得到的 curl 命令")

headers, cookies = convert(curl_str)
if not cookies:
    raise RuntimeError("无法从 WXREAD_CURL_BASH 解析出 cookies，请检查 Secrets 中的 curl 命令是否完整")
