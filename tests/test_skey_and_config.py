"""行为测试：get_wr_skey 的 payload 轮换 / response.cookies 取值，以及 READ_NUM 容错。

运行：
    python3 tests/test_skey_and_config.py [仓库根目录]
默认以本文件所在目录的上一级作为仓库根目录；也可传入其它目录以对照旧版基线。
仅用标准库，使用假 cookie，不接触真实凭据。
"""
import json
import os
import subprocess
import sys
import types

REPO = sys.argv[1] if len(sys.argv) > 1 else os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FAKE_CURL = (
    "curl -H 'Cookie: wr_skey=oldkey0000000000; RK=xxx' "
    "-H 'User-Agent: test' 'https://weread.qq.com/web/book/read'"
)
os.environ["WXREAD_CURL_BASH"] = FAKE_CURL
sys.path.insert(0, REPO)
import main  # noqa: E402

main.MAX_REQUEST_ATTEMPTS = 1  # 加速：只跑一轮，专注 payload 轮换与取值逻辑


def make_resp(cookies=None, set_cookie=""):
    r = types.SimpleNamespace()
    r.cookies = cookies or {}
    r.headers = {"Set-Cookie": set_cookie} if set_cookie else {}
    r.raise_for_status = lambda: None
    return r


def run_case(name, handler, expect):
    calls = []

    def fake_post(url, **kw):
        payload = json.loads(kw["data"])
        calls.append(payload)
        return handler(payload)

    main.requests.post = fake_post
    got = main.get_wr_skey()
    ok = got == expect
    print(f"[{'PASS' if ok else 'FAIL'}] {name}: got={got!r} expect={expect!r} calls={calls}")
    return ok


def check_read_num(value, expect):
    env = dict(os.environ)
    if value is None:
        env.pop("READ_NUM", None)
    else:
        env["READ_NUM"] = value
    code = "import sys; sys.path.insert(0, %r); import config; print(config.READ_NUM)" % REPO
    try:
        out = subprocess.check_output([sys.executable, "-c", code], env=env, stderr=subprocess.DEVNULL).decode().strip()
    except subprocess.CalledProcessError:
        out = "<crash>"
    ok = out == str(expect)
    print(f"[{'PASS' if ok else 'FAIL'}] READ_NUM={value!r}: got={out} expect={expect}")
    return ok


def check_convert(name, curl, expect_headers, expect_cookies):
    env = dict(os.environ)
    env["WXREAD_CURL_BASH"] = curl
    code = ("import sys, json; sys.path.insert(0, %r); import config; "
            "print(json.dumps({'headers': config.headers, 'cookies': config.cookies}, sort_keys=True))" % REPO)
    try:
        out = subprocess.check_output([sys.executable, "-c", code], env=env, stderr=subprocess.DEVNULL).decode().strip()
    except subprocess.CalledProcessError:
        out = "<crash>"
    expect = json.dumps({"headers": expect_headers, "cookies": expect_cookies}, sort_keys=True)
    ok = out == expect
    print(f"[{'PASS' if ok else 'FAIL'}] convert: {name}: got={out} expect={expect}")
    return ok


results = []

# 场景1：接口要求 ql=True，第一套 payload(ql=False) 无 wr_skey，轮换到第二套才成功
def h1(payload):
    if payload.get("ql") is True:
        return make_resp(cookies={"wr_skey": "newkey1234567890"})
    return make_resp()

results.append(run_case("payload 轮换(ql=True 才成功)", h1, "newkey12"))

# 场景2：wr_skey 仅在 response.cookies 中，Set-Cookie 头为空
def h2(payload):
    return make_resp(cookies={"wr_skey": "cookiekey98765432"})

results.append(run_case("response.cookies 取值", h2, "cookieke"))

# 场景3：兼容旧路径——wr_skey 仅在 Set-Cookie 头
def h3(payload):
    return make_resp(set_cookie="wr_skey=headerkey55555555; Path=/")

results.append(run_case("Set-Cookie 头回退", h3, "headerke"))

# 场景4：全部失败返回 None，不抛异常
def h4(payload):
    return make_resp()

results.append(run_case("全失败返回 None", h4, None))

# 场景5~10：READ_NUM 容错与夹紧（默认/合法/非法/下限/负数/上限）
results.append(check_read_num(None, 12))
results.append(check_read_num("8", 8))
results.append(check_read_num("abc", 12))
results.append(check_read_num("0", 1))
results.append(check_read_num("-5", 1))
results.append(check_read_num("999", 120))

# 场景11~13：curl 解析兼容双引号、--cookie / --header 长选项、反斜杠续行
results.append(check_convert(
    "双引号 + -H Cookie",
    'curl "https://weread.qq.com/web/book/read" -H "Cookie: wr_skey=abc; RK=1" -H "User-Agent: test"',
    {"User-Agent": "test"}, {"wr_skey": "abc", "RK": "1"}))
results.append(check_convert(
    "--cookie / --header 长选项",
    "curl --cookie 'a=1; wr_skey=xyz' --header 'Accept: */*' 'https://weread.qq.com/web/book/read'",
    {"Accept": "*/*"}, {"a": "1", "wr_skey": "xyz"}))
results.append(check_convert(
    "反斜杠续行多行 curl",
    "curl \\\n  -H 'Cookie: wr_skey=abc' \\\n  -H 'User-Agent: test' \\\n  'https://weread.qq.com/web/book/read'",
    {"User-Agent": "test"}, {"wr_skey": "abc"}))

print("\n===", "ALL PASS" if all(results) else "SOME FAILED", "===")
sys.exit(0 if all(results) else 1)
