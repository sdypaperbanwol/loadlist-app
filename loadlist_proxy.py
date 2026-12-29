# -*- coding: utf-8 -*-
"""
상차대기 (PC 웹 버전) — 로컬 프록시 / 실행기

이 프로그램이 하는 일 (exe로 만들어 PC마다 한 번만 배포):
  1) 켤 때마다 GitHub Pages에서 최신 화면(index.html, app.js 등)을 받아 둔다 (인터넷이 안 되면 마지막에 받은 것 사용)
  2) 이 PC 안에서만(127.0.0.1) 작은 서버를 열고, 크롬/엣지 창을 띄운다
  3) 화면이 TMS·SCM·scale 서버에 보내는 요청을 대신 전달한다 (브라우저는 다른 사이트를 직접 못 부르므로)
     - 전달하는 곳은 *.dygroup.co.kr 주소뿐이다
     - 계정(아이디·비밀번호)은 이 PC의 브라우저 설정칸에만 저장되고, 이 프로그램은 저장하지 않는다
  4) 창을 닫으면 잠시 뒤 스스로 종료한다

화면 동작은 전부 GitHub의 화면 파일 쪽에 있으므로, 평소 수정은 화면 파일만 올리면 된다.
이 파일(loadlist_proxy.py)을 고쳤을 때만 exe를 다시 빌드해야 한다.
"""
import os
import sys
import json
import time
import ssl
import hashlib
import struct
import threading
import subprocess
import webbrowser
import http.cookiejar
import urllib.parse
import urllib.request
import urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

VERSION = "1.0"
SCREEN_BASE = "https://sdypaperbanwol.github.io/loadlist-app/"   # 화면 파일을 받아오는 곳
SCREEN_FILES = ("index.html", "app.js", "logic.js", "net.js", "style.css")
ALLOWED_SUFFIX = ".dygroup.co.kr"                              # 요청을 대신 전달하는 서버 (이 도메인만)
PORTS = list(range(8851, 8861))                                  # 쓸 수 있는 포트 후보 (설정이 포트별로 저장되므로 첫 번째를 주로 씀)
WINDOW_TITLE = "상차대기"
CLOSE_GRACE_SEC = 4
IDLE_EXIT_SEC = 90
FETCH_TIMEOUT = 5
UPSTREAM_TIMEOUT = 30
MAX_BODY = 2 * 1024 * 1024
MUTEX_NAME = "Local\\loadlist_proxy"
MANIFEST_URL = "https://raw.githubusercontent.com/sdypaperbanwol/loadlist-app/main/version.json"   # 자동 업데이트 정보
PRODUCT = "loadlist"                  # version.json 안에서 이 프로그램의 항목 이름
UPDATE_SKIP_FILE = "loadlist_update_skip.json"


def exe_dir():
    if getattr(sys, "frozen", False):
        return os.path.dirname(os.path.abspath(sys.executable))
    return os.path.dirname(os.path.abspath(__file__))


def data_dir():
    d = exe_dir()
    try:
        t = os.path.join(d, ".w_test")
        with open(t, "w") as f:
            f.write("1")
        os.remove(t)
        return d
    except Exception:
        d = os.path.join(os.environ.get("APPDATA") or os.path.expanduser("~"), "상차대기")
        os.makedirs(d, exist_ok=True)
        return d


DATA_DIR = data_dir()
CACHE_DIR = os.path.join(DATA_DIR, "loadlist_screen_cache")
LOG_PATH = os.path.join(DATA_DIR, "loadlist_proxy.log")
state = {"closing_at": None, "last_ping": time.time(), "pinged": False, "port": None}


def log(msg):
    try:
        with open(LOG_PATH, "a", encoding="utf-8") as f:
            f.write(time.strftime("%Y-%m-%d %H:%M:%S ") + str(msg) + "\n")
        if os.path.getsize(LOG_PATH) > 200000:
            os.replace(LOG_PATH, LOG_PATH + ".old")
    except Exception:
        pass


# ───────── 인증서 / 통신 ─────────
_ssl_lock = threading.Lock()
_ssl_ctx = [None]


def get_ssl_ctx():
    if _ssl_ctx[0] is None:
        with _ssl_lock:
            if _ssl_ctx[0] is None:
                ctx = ssl.create_default_context()
                try:
                    import certifi
                    ctx.load_verify_locations(cafile=certifi.where())
                except Exception:
                    pass
                _ssl_ctx[0] = ctx
    return _ssl_ctx[0]


_jar = http.cookiejar.CookieJar()          # 서버 로그인 세션(쿠키)은 프로그램이 켜져 있는 동안만 메모리에 둔다
_opener_lock = threading.Lock()
_opener = [None]


def get_opener():
    if _opener[0] is None:
        with _opener_lock:
            if _opener[0] is None:
                _opener[0] = urllib.request.build_opener(
                    urllib.request.HTTPCookieProcessor(_jar),
                    urllib.request.HTTPSHandler(context=get_ssl_ctx()),
                )
    return _opener[0]


def host_allowed(host):
    h = (host or "").lower().rstrip(".")
    return h == ALLOWED_SUFFIX[1:] or h.endswith(ALLOWED_SUFFIX)


def fetch_screen(name):
    """GitHub Pages에서 화면 파일을 받는다. 실패하면 마지막에 받아 둔 파일을 쓴다."""
    url = SCREEN_BASE + name + "?t=" + str(int(time.time()))
    cache = os.path.join(CACHE_DIR, name)
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "loadlist-proxy", "Cache-Control": "no-cache"})
        with urllib.request.urlopen(req, timeout=FETCH_TIMEOUT, context=get_ssl_ctx()) as r:
            data = r.read()
        if not data:
            raise ValueError("빈 파일")
        try:
            os.makedirs(CACHE_DIR, exist_ok=True)
            with open(cache, "wb") as f:
                f.write(data)
        except Exception:
            pass
        return data
    except Exception as e:
        log("화면 파일 받기 실패 %s: %s" % (name, e))
        try:
            with open(cache, "rb") as f:
                return f.read()
        except Exception:
            return None


def relay(req):
    """화면이 보낸 요청 하나를 서버에 전달하고 {status, headers, body}를 돌려준다"""
    url = str(req.get("url") or "")
    p = urllib.parse.urlparse(url)
    if p.scheme not in ("http", "https") or not host_allowed(p.hostname):
        raise PermissionError("허용되지 않은 주소입니다")
    method = str(req.get("method") or "GET").upper()
    if method not in ("GET", "POST", "PUT", "DELETE", "PATCH"):
        raise PermissionError("허용되지 않은 방식입니다")
    headers = {}
    for k, v in (req.get("headers") or {}).items():
        kl = str(k).lower()
        if kl in ("host", "content-length", "connection", "cookie", "transfer-encoding", "origin", "referer"):
            continue
        headers[str(k)] = str(v)
    data = req.get("data")
    body = None
    if data is not None:
        if req.get("form"):
            body = urllib.parse.urlencode(data if isinstance(data, dict) else {}).encode("utf-8")
            headers["Content-Type"] = "application/x-www-form-urlencoded"
        elif isinstance(data, str):
            body = data.encode("utf-8")
        else:
            body = json.dumps(data, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json"
        if len(body) > MAX_BODY:
            raise ValueError("본문이 너무 큽니다")
    r = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        resp = get_opener().open(r, timeout=UPSTREAM_TIMEOUT)
    except urllib.error.HTTPError as e:
        resp = e                                   # 4xx/5xx도 상태코드와 본문을 그대로 돌려준다
    raw = resp.read()
    hd = {}
    for k, v in resp.headers.items():
        if k.lower() == "set-cookie":
            continue                               # 쿠키는 이 프로그램이 보관하므로 화면에 넘기지 않음
        hd[k.lower()] = v
    code = getattr(resp, "status", None) or getattr(resp, "code", 200)
    return {"status": code, "headers": hd, "body": raw.decode("utf-8", "replace")}


# 창이 켜져 있는지 알려주는 작은 코드 (화면 파일에는 없고, 이 프로그램이 index.html에 끼워 넣는다)
INJECT = """<script>
(function () {
  var H = { 'X-Loadlist': '1' };
  function ping() { try { fetch('/local/ping', { method: 'POST', headers: H }); } catch (e) { } }
  ping(); setInterval(ping, 20000);
  window.addEventListener('pagehide', function () { try { navigator.sendBeacon('/local/closing'); } catch (e) { } });
})();
</script>
"""


class Handler(BaseHTTPRequestHandler):
    server_version = "LoadlistProxy/" + VERSION
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def _host_ok(self):
        host = (self.headers.get("Host") or "").lower()
        return host in ("127.0.0.1:%s" % state["port"], "localhost:%s" % state["port"])

    def _origin_ok(self):
        o = self.headers.get("Origin")
        if not o:
            return True
        return o.lower() in ("http://127.0.0.1:%s" % state["port"], "http://localhost:%s" % state["port"])

    def _send(self, code, body=b"", ctype="application/json; charset=utf-8"):
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _read_body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > MAX_BODY:
            raise ValueError("본문이 너무 큽니다")
        return self.rfile.read(n) if n else b""

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/local/who":
            return self._send(200, json.dumps({"app": "loadlist-proxy", "version": VERSION}))
        if not self._host_ok():
            return self._send(403, "forbidden", "text/plain")
        if path in ("/", "/index.html"):
            state["closing_at"] = None
            data = fetch_screen("index.html")
            if data is None:
                return self._send(502, "화면을 받지 못했습니다. 인터넷 연결을 확인한 뒤 다시 열어 주세요.", "text/plain; charset=utf-8")
            html = data.decode("utf-8", "replace")
            i = html.lower().rfind("</body>")
            html = html[:i] + INJECT + html[i:] if i >= 0 else html + INJECT
            return self._send(200, html, "text/html; charset=utf-8")
        name = path.lstrip("/")
        if name in SCREEN_FILES:
            data = fetch_screen(name)
            if data is None:
                return self._send(502, "not available", "text/plain")
            ctype = "application/javascript; charset=utf-8" if name.endswith(".js") else ("text/css; charset=utf-8" if name.endswith(".css") else "text/html; charset=utf-8")
            return self._send(200, data, ctype)
        self._send(404, "not found", "text/plain")

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        if not self._host_ok() or not self._origin_ok():
            return self._send(403, json.dumps({"message": "허용되지 않은 접근입니다."}))
        # 창이 열려 있다는 신호 (sendBeacon은 사용자 지정 헤더를 못 붙이므로 Host/Origin 확인만)
        if path == "/local/closing":
            state["closing_at"] = time.time() + CLOSE_GRACE_SEC
            return self._send(200, json.dumps({"ok": True}))
        if self.headers.get("X-Loadlist") != "1":
            return self._send(403, json.dumps({"message": "잘못된 요청입니다."}))
        try:
            if path == "/local/ping":
                state["closing_at"] = None
                state["last_ping"] = time.time()
                state["pinged"] = True
                return self._send(200, json.dumps({"ok": True, "version": VERSION}))
            if path == "/relay":
                req = json.loads(self._read_body().decode("utf-8") or "{}")
                try:
                    out = relay(req)
                except PermissionError as e:
                    return self._send(403, json.dumps({"message": str(e)}, ensure_ascii=False))
                return self._send(200, json.dumps(out, ensure_ascii=False))
            self._send(404, json.dumps({"message": "없는 경로입니다."}))
        except Exception as e:
            log("전달 실패 %s: %s" % (path, e))
            self._send(502, json.dumps({"message": "서버에 연결할 수 없습니다: %s" % e}, ensure_ascii=False))


# ───────── 창 열기 / 단일 실행 / 종료 감시 ─────────
def already_running():
    for p in PORTS:
        try:
            with urllib.request.urlopen("http://127.0.0.1:%d/local/who" % p, timeout=1.5) as r:
                if json.loads(r.read().decode("utf-8")).get("app") == "loadlist-proxy":
                    return p
        except Exception:
            continue
    return None


def browser_candidates():
    c = []
    for env in ("PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"):
        b = os.environ.get(env)
        if not b:
            continue
        c += [os.path.join(b, "Google", "Chrome", "Application", "chrome.exe"),
              os.path.join(b, "Microsoft", "Edge", "Application", "msedge.exe")]
    return [x for x in c if os.path.exists(x)]


def open_window(url):
    """크롬/엣지가 있으면 주소창 없는 앱 창(--app)으로, 없으면 기본 브라우저로 연다"""
    for exe in browser_candidates():
        try:
            subprocess.Popen([exe, "--app=" + url, "--window-size=900,900"])
            return
        except Exception as e:
            log("브라우저 실행 실패 %s: %s" % (exe, e))
    webbrowser.open(url)


def watchdog(server):
    while True:
        time.sleep(1)
        now = time.time()
        ca = state.get("closing_at")
        if ca and now > ca:
            log("창이 닫혀서 종료")
            os._exit(0)
        idle = now - state["last_ping"]
        limit = IDLE_EXIT_SEC if state["pinged"] else 180
        if idle > limit:
            log("브라우저가 닫혀서 종료")
            os._exit(0)


_mutex_handle = [None]


def bring_existing_to_front():
    if os.name != "nt":
        return False
    try:
        import ctypes
        from ctypes import wintypes
        u = ctypes.windll.user32
        found = []
        EnumProc = ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)

        def cb(hwnd, _):
            try:
                n = u.GetWindowTextLengthW(hwnd)
                if n > 0:
                    buf = ctypes.create_unicode_buffer(n + 1)
                    u.GetWindowTextW(hwnd, buf, n + 1)
                    t = buf.value
                    if t == WINDOW_TITLE or t.startswith(WINDOW_TITLE + " -") or t.endswith("- " + WINDOW_TITLE):
                        found.append(hwnd)
            except Exception:
                pass
            return True

        u.EnumWindows(EnumProc(cb), 0)
        if not found:
            return False
        hwnd = found[0]
        u.ShowWindow(hwnd, 9 if u.IsIconic(hwnd) else 5)
        u.keybd_event(0x12, 0, 0, 0)
        u.keybd_event(0x12, 0, 2, 0)
        u.SetForegroundWindow(hwnd)
        u.BringWindowToTop(hwnd)
        return True
    except Exception as e:
        log("창 앞으로 가져오기 실패: %s" % e)
        return False


def acquire_single():
    """하나만 실행되게 한다. 이미 켜져 있으면 열려 있는 창만 앞으로 가져온 뒤 False"""
    if os.name != "nt":
        return already_running() is None
    import ctypes
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.CreateMutexW.restype = ctypes.c_void_p
    k.CreateMutexW.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_wchar_p]
    k.CloseHandle.argtypes = [ctypes.c_void_p]
    for i in range(20):
        ctypes.set_last_error(0)
        h = k.CreateMutexW(None, False, MUTEX_NAME)
        if ctypes.get_last_error() != 183:
            _mutex_handle[0] = h
            return True
        k.CloseHandle(h)
        p = already_running()
        if p:
            if not bring_existing_to_front():
                open_window("http://127.0.0.1:%d/" % p)
            return False
        time.sleep(0.3)
    bring_existing_to_front()
    return False


def _exe_bits():
    return struct.calcsize("P") * 8


# ───────── 프록시 자동 업데이트 (exe 전용) ─────────
# 켜져 있는 동안 뒤에서 GitHub 의 version.json 을 읽어, 새 버전이 있으면 새 exe 를 받아 검증한 뒤
# 현재 exe 를 .old 로 바꾸고 새 exe 를 원래 이름으로 저장한다. 창은 건드리지 않고, 다음에 켤 때 새 버전으로 켜진다.
def _ver_tuple(v):
    try:
        return tuple(int(x) for x in str(v).strip().split("."))
    except Exception:
        return None


def _read_url(url, timeout, binary=False):
    sep = "&" if "?" in url else "?"
    full = url if url.startswith("file:") else "%s%st=%d" % (url, sep, int(time.time()))
    req = urllib.request.Request(full, headers={"User-Agent": "loadlist-proxy", "Cache-Control": "no-cache"})
    with urllib.request.urlopen(req, timeout=timeout, context=get_ssl_ctx()) as r:
        return r.read() if binary else r.read().decode("utf-8")


def selftest_exe(path, timeout=60):
    """받은 exe 가 실제로 켜지는지 확인한다 (켜서 버전만 파일에 쓰고 바로 끝나게 한다)"""
    out = path + ".selftest"
    try:
        if os.path.exists(out):
            os.remove(out)
        subprocess.run([path, "--selftest", out], timeout=timeout, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        with open(out, encoding="utf-8") as f:
            return f.read().startswith("LOADLIST_OK")
    except Exception as e:
        log("자체 점검 실패: %s" % e)
        return False
    finally:
        try:
            os.remove(out)
        except Exception:
            pass


def check_and_update(exe_path, manifest_url=None, bits=None, cur=None, selftest=None):
    """새 버전이 있으면 받아서 교체한다. 결과 문자열을 돌려준다 (로그·시험용)"""
    cur = cur or VERSION
    bits = bits or _exe_bits()
    selftest = selftest or selftest_exe
    d = os.path.dirname(exe_path)
    if not os.access(d, os.W_OK):
        return "skip:no-write"
    try:
        man = json.loads(_read_url(manifest_url or MANIFEST_URL, 4)).get(PRODUCT) or {}
    except Exception as e:
        return "skip:manifest %s" % e
    newv = man.get("version")
    if not _ver_tuple(newv) or not _ver_tuple(cur) or _ver_tuple(newv) <= _ver_tuple(cur):
        return "uptodate"
    try:
        with open(os.path.join(DATA_DIR, UPDATE_SKIP_FILE), encoding="utf-8") as f:
            if (json.load(f) or {}).get("version") == newv:
                return "skip:failed-before"
    except Exception:
        pass
    item = man.get("x64" if bits == 64 else "x86") or {}
    url, sha = item.get("url"), str(item.get("sha256") or "").lower()
    if not url or len(sha) != 64:
        return "skip:no-entry"
    new_path = exe_path + ".new"
    try:
        data = _read_url(url, 120, binary=True)
        if hashlib.sha256(data).hexdigest() != sha:
            raise ValueError("해시 불일치")
        with open(new_path, "wb") as f:
            f.write(data)
        if not selftest(new_path):
            raise ValueError("새 exe 가 켜지지 않음")
        old_path = exe_path + ".old"
        if os.path.exists(old_path):
            os.remove(old_path)
        os.replace(exe_path, old_path)            # 실행 중인 exe 도 이름은 바꿀 수 있다
        try:
            os.replace(new_path, exe_path)
        except Exception:
            os.replace(old_path, exe_path)        # 실패하면 원래대로
            raise
        log("업데이트 완료 %s -> %s (다음에 켜면 새 버전)" % (cur, newv))
        return "updated:%s" % newv
    except Exception as e:
        log("업데이트 실패 %s: %s" % (newv, e))
        try:
            with open(os.path.join(DATA_DIR, UPDATE_SKIP_FILE), "w", encoding="utf-8") as f:
                json.dump({"version": newv}, f)
        except Exception:
            pass
        try:
            if os.path.exists(new_path):
                os.remove(new_path)
        except Exception:
            pass
        return "failed:%s" % e


def cleanup_old_exe():
    try:
        if getattr(sys, "frozen", False):
            o = sys.executable + ".old"
            if os.path.exists(o):
                os.remove(o)
    except Exception:
        pass


def background_update():
    time.sleep(8)   # 화면이 뜨는 동안은 건드리지 않는다
    try:
        if getattr(sys, "frozen", False):
            r = check_and_update(os.path.abspath(sys.executable))
            if not r.startswith("uptodate"):
                log("자동 업데이트: %s" % r)
    except Exception as e:
        log("자동 업데이트 오류: %s" % e)


def main():
    if "--selftest" in sys.argv:       # 빌드 점검용: 켜지는지만 확인
        try:
            out = sys.argv[sys.argv.index("--selftest") + 1]
            get_ssl_ctx()
            with open(out, "w", encoding="utf-8") as f:
                f.write("LOADLIST_OK %s %d" % (VERSION, _exe_bits()))
            return 0
        except Exception:
            return 1
    cleanup_old_exe()
    if not acquire_single():
        return 0
    server = None
    for port in PORTS:
        try:
            server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
            state["port"] = port
            break
        except OSError:
            continue
    if server is None:
        log("사용 가능한 포트가 없음")
        return 1
    server.daemon_threads = True
    threading.Thread(target=watchdog, args=(server,), daemon=True).start()
    threading.Thread(target=get_ssl_ctx, daemon=True).start()
    open_window("http://127.0.0.1:%d/" % state["port"])
    log("시작 포트 %s (버전 %s)" % (state["port"], VERSION))
    threading.Thread(target=background_update, daemon=True).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
