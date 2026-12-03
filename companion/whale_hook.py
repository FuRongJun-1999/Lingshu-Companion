# -*- coding: utf-8 -*-
"""whale_hook.py · 接收 B 站养鱼插件（dsh-bili-whale）的通知，转成桌宠动作

# 功能名：养鱼插件 → 桌宠通知端点
# 生效条件：插件侧 notify.type=webhook 且 url 指向本端点（默认 http://127.0.0.1:8796/notify）
# 子功能：
#   - POST /notify 接收插件推送（报备/日记摘要），落到 data/whale/notifications.jsonl
#   - 同一条内容驱动桌宠：姿态 + 表情；配置打开时本地 TTS 出声（带口型）
#   - GET /health 返回状态与最近计数，便于插件侧/人核对
# 执行：python companion/whale_hook.py
# 验证方式：test_whale_hook.py（离线）；curl 一条 POST 看桌宠日志出现姿态
# 不适用条件：
#   - 只监听回环；插件与本程序须在同一台机器
#   - bridge 8789 不在跑时只落盘，动作静默失败
"""
from __future__ import annotations

import json
import os
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
CFG_PATH = Path(os.environ.get("WHALE_HOOK_CONFIG") or (REPO / "config" / "whale.local.json"))
BODY_LIMIT = 64 * 1024


def load_config() -> dict:
    try:
        value = json.loads(CFG_PATH.read_text(encoding="utf-8"))
        return value if isinstance(value, dict) else {}
    except Exception:
        return {}


CFG = load_config()
_BODY = CFG.get("body") if isinstance(CFG.get("body"), dict) else {}
PORT = int(CFG.get("port") or 8796)
TOKEN = str(CFG.get("token") or "").strip()
LOG_PATH = Path(CFG.get("log") or (REPO / "data" / "whale" / "notifications.jsonl"))
SPEAK = bool(_BODY.get("speak", False))
BODY_ENABLED = _BODY.get("enabled") is not False
BRIDGE = str(_BODY.get("bridge") or "http://127.0.0.1:8789")


def pick_text(payload: dict) -> str:
    """插件推的是哪种字段不固定，按常见键取第一条非空文本。"""
    for key in ("text", "message", "body", "summary", "content", "title"):
        value = payload.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    items = payload.get("messages")
    if isinstance(items, list):
        for value in items:
            if isinstance(value, str) and value.strip():
                return value.strip()
    return ""


class Notifier:
    """落盘 + 驱动桌面形象。反应失败不影响落盘。"""

    def __init__(self, body_enabled: bool = BODY_ENABLED, bridge: str = BRIDGE,
                 speak: bool = SPEAK, log_path: Path = LOG_PATH):
        self.body_enabled = body_enabled
        self.bridge = bridge
        self.speak = speak
        self.log_path = Path(log_path)
        self.count = 0
        self._reactor = None

    def _react(self, text: str) -> None:
        try:
            from qq_body import QQBody
        except Exception:
            return
        try:
            if self._reactor is None:
                self._reactor = QQBody(bridge=self.bridge, speak_private=self.speak,
                                       speak_group=False)
            self._reactor.react(text, "private")
        except Exception:
            pass

    def record(self, payload: dict) -> dict:
        text = pick_text(payload)
        entry = {
            "ts": time.strftime("%Y-%m-%dT%H:%M:%S"),
            "text": text,
            "raw": payload,
        }
        try:
            self.log_path.parent.mkdir(parents=True, exist_ok=True)
            with self.log_path.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
        except Exception:
            return {"ok": False, "error": "write failed"}
        self.count += 1
        if self.body_enabled and text:
            self._react(text)
        return {"ok": True, "text_len": len(text), "count": self.count}


def make_handler(notifier: Notifier, token: str = TOKEN):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def _json(self, payload: dict, code: int = 200):
            raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("content-type", "application/json; charset=utf-8")
            self.send_header("content-length", str(len(raw)))
            self.send_header("cache-control", "no-store")
            self.end_headers()
            self.wfile.write(raw)

        def _host_ok(self) -> bool:
            host = self.headers.get("Host", "")
            try:
                parsed = urllib.parse.urlsplit("http://" + host)
            except ValueError:
                return False
            return parsed.hostname in ("127.0.0.1", "localhost") and parsed.port == self.server.server_address[1]

        def _token_ok(self, query: dict) -> bool:
            if not token:
                return True
            return token in (self.headers.get("X-Whale-Token"), (query.get("token") or [""])[0])

        def do_GET(self):
            if not self._host_ok():
                return self._json({"ok": False, "error": "forbidden"}, 403)
            url = urllib.parse.urlparse(self.path)
            if url.path == "/health":
                return self._json({"ok": True, "count": notifier.count,
                                   "body": notifier.body_enabled, "speak": notifier.speak})
            return self._json({"ok": False, "error": "not found"}, 404)

        def do_POST(self):
            if not self._host_ok():
                return self._json({"ok": False, "error": "forbidden"}, 403)
            url = urllib.parse.urlparse(self.path)
            query = urllib.parse.parse_qs(url.query)
            if url.path != "/notify":
                return self._json({"ok": False, "error": "not found"}, 404)
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                return self._json({"ok": False, "error": "bad length"}, 400)
            if length <= 0 or length > BODY_LIMIT:
                return self._json({"ok": False, "error": "bad length"}, 400)
            # 先把请求体读完再做任何拒绝：带着未读的体回 403/415，客户端会看到连接被重置
            raw = self.rfile.read(length)
            if not self._token_ok(query):
                return self._json({"ok": False, "error": "bad token"}, 403)
            ctype = self.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
            if ctype != "application/json":
                return self._json({"ok": False, "error": "application/json required"}, 415)
            try:
                payload = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                return self._json({"ok": False, "error": "invalid JSON"}, 400)
            if not isinstance(payload, dict):
                return self._json({"ok": False, "error": "JSON object required"}, 400)
            return self._json(notifier.record(payload))

    return Handler


def main() -> int:
    notifier = Notifier()
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), make_handler(notifier))
    print("养鱼通知端点: http://127.0.0.1:%d/notify" % PORT)
    print("  落盘 %s" % LOG_PATH)
    print("  桌面 %s · 出声 %s · token %s" % (
        "开" if notifier.body_enabled else "关",
        "开" if notifier.speak else "关",
        "已设" if TOKEN else "未设"))
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
