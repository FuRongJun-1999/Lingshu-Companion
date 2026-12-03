# -*- coding: utf-8 -*-
"""whale_hook 的离线测试：落盘、字段拾取、token 与 Content-Type 校验，不连 bridge。"""
from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

import whale_hook


def _server(tmp_path, token=""):
    notifier = whale_hook.Notifier(body_enabled=False, log_path=tmp_path / "n.jsonl")
    srv = ThreadingHTTPServer(("127.0.0.1", 0), whale_hook.make_handler(notifier, token))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, notifier


def _post(port, payload, *, token=None, path="/notify", ctype="application/json"):
    headers = {"content-type": ctype}
    if token is not None:
        headers["X-Whale-Token"] = token
    req = urllib.request.Request(
        "http://127.0.0.1:%d%s" % (port, path),
        data=json.dumps(payload).encode("utf-8"), headers=headers, method="POST")
    return urllib.request.urlopen(req, timeout=5)


def _expect_error(fn, port, payload, expected=403, **kw):
    try:
        fn(port, payload, **kw)
    except urllib.error.HTTPError as exc:
        assert exc.code == expected, exc.code
        return True
    raise AssertionError("应被拒绝")


def test_pick_text_prefers_known_fields():
    assert whale_hook.pick_text({"body": " b ", "title": "t"}) == "b"
    assert whale_hook.pick_text({"title": "t"}) == "t"
    assert whale_hook.pick_text({"messages": ["", "x"]}) == "x"
    assert whale_hook.pick_text({}) == ""


def test_record_appends_and_counts(tmp_path):
    n = whale_hook.Notifier(body_enabled=False, log_path=tmp_path / "n.jsonl")
    out = n.record({"text": "她今晚看了一个视频"})
    assert out["ok"] is True and out["count"] == 1
    line = (tmp_path / "n.jsonl").read_text(encoding="utf-8").strip()
    assert json.loads(line)["text"] == "她今晚看了一个视频"


def test_endpoint_accepts_json_and_logs(tmp_path):
    srv, notifier = _server(tmp_path)
    try:
        port = srv.server_address[1]
        with _post(port, {"text": "报备：发了一条评论"}) as r:
            assert r.status == 200
        assert notifier.count == 1
        with urllib.request.urlopen("http://127.0.0.1:%d/health" % port, timeout=5) as r:
            assert json.loads(r.read())["count"] == 1
    finally:
        srv.shutdown(); srv.server_close()


def test_endpoint_rejects_wrong_token(tmp_path):
    srv, _ = _server(tmp_path, token="s3cret")
    try:
        port = srv.server_address[1]
        assert _expect_error(_post, port, {"text": "x"}, token="bad") is True
        with _post(port, {"text": "x"}, token="s3cret") as r:
            assert r.status == 200
    finally:
        srv.shutdown(); srv.server_close()


def test_endpoint_rejects_non_json(tmp_path):
    srv, _ = _server(tmp_path)
    try:
        port = srv.server_address[1]
        assert _expect_error(_post, port, {"text": "x"}, expected=415, ctype="text/plain") is True
    finally:
        srv.shutdown(); srv.server_close()
