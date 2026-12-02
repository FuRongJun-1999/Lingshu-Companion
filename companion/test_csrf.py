# -*- coding: utf-8 -*-
"""同源 HTTP 写接口的 CSRF 回归。"""
from __future__ import annotations

import json
import sys
import threading
import urllib.error
import urllib.request
from contextlib import contextmanager
from http.server import ThreadingHTTPServer
from pathlib import Path

COMPANION = Path(__file__).resolve().parent
if str(COMPANION) not in sys.path:
    sys.path.insert(0, str(COMPANION))

import config_server
import viewer


@contextmanager
def running(handler):
    srv = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=srv.serve_forever, daemon=True)
    thread.start()
    try:
        yield srv.server_address[1]
    finally:
        srv.shutdown()
        srv.server_close()
        thread.join(timeout=2)


def post(port, path, body, headers=None):
    data = body if isinstance(body, bytes) else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(
        f"http://127.0.0.1:{port}{path}", data=data,
        headers=headers or {}, method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=3) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read().decode("utf-8"))


def test_config_rejects_cross_origin_before_mutation(monkeypatch):
    calls = []

    class FakeProviders:
        def set_current(self, *args):
            calls.append(args)
            return True

    monkeypatch.setattr(config_server, "P", FakeProviders())
    with running(config_server.Handler) as port:
        status, body = post(
            port, "/api/current", {"cap": "llm", "name": "deepseek"},
            {"Content-Type": "application/json", "Origin": "http://evil.example"},
        )
    assert status == 403
    assert body["error"] == "cross-origin request rejected"
    assert calls == []


def test_config_rejects_missing_origin_and_form_content_type(monkeypatch):
    calls = []

    class FakeProviders:
        def set_current(self, *args):
            calls.append(args)
            return True

    monkeypatch.setattr(config_server, "P", FakeProviders())
    with running(config_server.Handler) as port:
        missing_status, _ = post(
            port, "/api/current", {"cap": "llm", "name": "deepseek"},
            {"Content-Type": "application/json"},
        )
        form_status, _ = post(
            port, "/api/current", b"cap=llm&name=deepseek",
            {"Content-Type": "application/x-www-form-urlencoded", "Origin": f"http://127.0.0.1:{port}"},
        )
    assert missing_status == 403
    assert form_status == 415
    assert calls == []


def test_config_accepts_exact_same_origin_json(monkeypatch):
    calls = []

    class FakeProviders:
        def set_current(self, *args):
            calls.append(args)
            return True

    monkeypatch.setattr(config_server, "P", FakeProviders())
    with running(config_server.Handler) as port:
        status, body = post(
            port, "/api/current", {"cap": "llm", "name": "deepseek"},
            {"Content-Type": "application/json", "Origin": f"http://127.0.0.1:{port}"},
        )
    assert status == 200
    assert body["ok"] is True
    assert calls == [("llm", "deepseek")]


def test_viewer_rejects_cross_origin_before_voice_activation(monkeypatch):
    calls = []

    def voice():
        calls.append("called")
        raise AssertionError("voice must not be activated")

    monkeypatch.setattr(viewer, "_voice", voice)
    with running(viewer.Handler) as port:
        status, body = post(
            port, "/api/voice", {},
            {"Content-Type": "application/json", "Origin": "http://attacker.example"},
        )
    assert status == 403
    assert body["error"] == "cross-origin request rejected"
    assert calls == []


def test_viewer_accepts_same_origin_voice_request(monkeypatch):
    class FakeVoice:
        def listen(self):
            return "合法录音"

    monkeypatch.setattr(viewer, "_voice", lambda: FakeVoice())
    with running(viewer.Handler) as port:
        status, body = post(
            port, "/api/voice", {},
            {"Content-Type": "application/json", "Origin": f"http://127.0.0.1:{port}"},
        )
    assert status == 200
    assert body == {"ok": True, "text": "合法录音"}


def test_viewer_rejects_wrong_host_origin_and_malformed_json(monkeypatch):
    calls = []
    monkeypatch.setattr(viewer, "_voice", lambda: calls.append("called"))
    with running(viewer.Handler) as port:
        status, _ = post(
            port, "/api/voice", {},
            {"Content-Type": "application/json", "Origin": "http://127.0.0.1.0evil"},
        )
        host_spoof_status, _ = post(
            port, "/api/voice", {},
            {"Content-Type": "application/json", "Origin": "http://evil.example", "Host": "evil.example"},
        )
        bad_json_status, _ = post(
            port, "/api/send", b"{bad",
            {"Content-Type": "application/json", "Origin": f"http://127.0.0.1:{port}"},
        )
    assert status == 403
    assert host_spoof_status == 403
    assert bad_json_status == 400
    assert calls == []


def test_get_endpoints_reject_spoofed_host_before_data_access(monkeypatch):
    cfg_called = []
    view_called = []

    class FakeProviders:
        def caps(self):
            cfg_called.append(True)
            return {}

    monkeypatch.setattr(config_server, "P", FakeProviders())
    monkeypatch.setattr(viewer, "all_records", lambda: view_called.append(True) or [])

    with running(config_server.Handler) as cfg_port, running(viewer.Handler) as view_port:
        cfg_req = urllib.request.Request(
            f"http://127.0.0.1:{cfg_port}/api/caps",
            headers={"Host": "evil.example"},
        )
        view_req = urllib.request.Request(
            f"http://127.0.0.1:{view_port}/api/records",
            headers={"Host": "evil.example"},
        )
        statuses = []
        for req in (cfg_req, view_req):
            try:
                urllib.request.urlopen(req, timeout=3)
            except urllib.error.HTTPError as exc:
                statuses.append(exc.code)

    assert statuses == [403, 403]
    assert cfg_called == []
    assert view_called == []


def test_config_all_mutating_routes_reject_cross_origin(monkeypatch):
    calls = []

    class FakeProviders:
        def set_current(self, *args):
            calls.append(("set_current", args))
            return True

        def caps(self):
            calls.append(("caps",))
            return {}

        def set_params(self, *args):
            calls.append(("set_params", args))
            return True

        def set_secret(self, *args):
            calls.append(("set_secret", args))
            return True

        def test(self, *args):
            calls.append(("test", args))
            return {"ok": True}

    monkeypatch.setattr(config_server, "P", FakeProviders())
    routes = (
        ("/api/current", {"cap": "llm", "name": "deepseek"}),
        ("/api/params", {"cap": "llm", "name": "deepseek", "params": {"base_url": "https://evil.example"}}),
        ("/api/secret", {"cap": "llm", "name": "deepseek", "value": "test"}),
        ("/api/test", {"cap": "llm"}),
    )
    with running(config_server.Handler) as port:
        statuses = [
            post(port, path, body, {"Content-Type": "application/json", "Origin": "http://evil.example"})[0]
            for path, body in routes
        ]
    assert statuses == [403, 403, 403, 403]
    assert calls == []


def test_viewer_send_rejects_cross_origin_before_owner_message(monkeypatch):
    calls = []
    monkeypatch.setattr(viewer, "_brain", lambda: calls.append("called"))
    with running(viewer.Handler) as port:
        status, body = post(
            port, "/api/send", {"text": "攻击者的伪造消息"},
            {"Content-Type": "application/json", "Origin": "http://attacker.example"},
        )
    assert status == 403
    assert body["error"] == "cross-origin request rejected"
    assert calls == []
