# -*- coding: utf-8 -*-
"""test_fixes.py · 核心链路 Bug 回归测试"""
from __future__ import annotations

import base64
import gc
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import types
import urllib.error
import urllib.request
import warnings
import wave
from http.server import ThreadingHTTPServer
from pathlib import Path

import pytest

import body as B
import config_server
import lingshu
import llm
import main as M
import model_server
import providers
import start_live
from perceive import one
from scripts import ScriptBook
from speak import speak
from store import MdStore


def test_config_server_preserves_key_ref(tmp_path, monkeypatch):
    """保存服务商参数后应保留原有 key_ref，避免密钥失效。"""
    conf_dir = tmp_path / "config"
    monkeypatch.setattr(providers, "CONF_DIR", conf_dir)
    monkeypatch.setattr(providers, "SERVICES", conf_dir / "services.json")
    monkeypatch.setattr(providers, "SECRETS", conf_dir / "secrets.json")
    reg = providers.Registry()
    reg.set_secret("deepseek_api_key", "sk-initial")
    monkeypatch.setattr(config_server, "P", reg)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), config_server.Handler)
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    try:
        payload = json.dumps({
            "cap": "llm",
            "name": "deepseek",
            "params": {
                "base_url": "https://api.deepseek.com",
                "model": "deepseek-chat",
                "temperature": 0.7,
                "max_tokens": 120,
            },
        }).encode("utf-8")
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/api/params",
            data=payload,
            headers={"content-type": "application/json", "Origin": f"http://127.0.0.1:{port}"},
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            assert json.loads(resp.read().decode("utf-8"))["ok"] is True

        # key_ref 应保留，原有密钥仍可读到
        assert reg.get("llm", "deepseek")["params"].get("api_key") == "sk-initial"

        # 紧接着通过 /api/secret 更新密钥也应成功
        sec_payload = json.dumps({
            "cap": "llm",
            "name": "deepseek",
            "value": "sk-updated",
        }).encode("utf-8")
        req2 = urllib.request.Request(
            f"http://127.0.0.1:{port}/api/secret",
            data=sec_payload,
            headers={"content-type": "application/json", "Origin": f"http://127.0.0.1:{port}"},
        )
        with urllib.request.urlopen(req2, timeout=5) as resp2:
            assert json.loads(resp2.read().decode("utf-8"))["ok"] is True
        assert reg.get("llm", "deepseek")["params"].get("api_key") == "sk-updated"
    finally:
        srv.shutdown()
        srv.server_close()


def test_speak_trims_llm_before_verdict(monkeypatch):
    """超长 LLM 回复应先剥离标记并截断，再过 verdict 长度检查。"""
    long_reply = (
        "（微笑）主人好呀！今天怎么这么早来直播间呀？"
        "其实我准备了好多关于长期记忆和自我认知的问题想和主人一起探讨，"
        "如果把一个人过去五年的记忆全部擦掉，他还算不算同一个人呢？"
        "而且如果记忆是可以随时备份恢复的，那今天和明天的我又有什么区别呢？"
    )
    assert len(long_reply) > 90
    monkeypatch.setattr(llm, "available", lambda: True)
    monkeypatch.setattr(llm, "chat", lambda *a, **kw: long_reply)

    r = speak(ScriptBook(), "你好呀", actor_name="小花", use_llm=True)
    assert r.source == "llm"
    assert len(r.text) <= 90
    assert "（微笑）" not in r.text


def test_speak_rejects_ai_prefix_after_stripping_marks(monkeypatch):
    """开头带动作标记的 AI 自述口吻也应被 verdict 拦截。"""
    monkeypatch.setattr(llm, "available", lambda: True)
    monkeypatch.setattr(
        llm, "chat",
        lambda *a, **kw: "（微笑）作为一个人工智能，我无法回答这个问题。",
    )
    r = speak(ScriptBook(), "你好呀", actor_name="小花", use_llm=True)
    assert r.source == "template"


def test_main_handle_echo_with_voice_and_memory_without_voice(tmp_path, monkeypatch):
    """echo 模式配 body 不应 UnboundLocalError；无 body 时也应写入灵枢记忆。"""
    store = MdStore(tmp_path)
    recorded = []
    monkeypatch.setattr(lingshu, "enqueue", lambda *a, **kw: recorded.append((a, kw)))

    class DummyBody:
        def speak(self, text, acts, expr=None, motion=None):
            return {"acted": True, "spoke": True}

    # 1. echo + body 不崩溃
    M.handle(store, one("你好", actor_id="u1", actor_name="小花"), M.echo_reply, DummyBody())
    assert len(recorded) == 1

    # 2. 不开 body 也应写灵枢记忆（非 idle）
    M.handle(store, one("再聊一句", actor_id="u1", actor_name="小花"), M.echo_reply, None)
    assert len(recorded) == 2

    # 3. idle 不写灵枢记忆
    M.handle(store, one("", kind="idle"), M.rule_reply, None)
    assert len(recorded) == 2


def test_lingshu_flush_waits_for_inflight_write(monkeypatch):
    """flush() 必须等待最后一条正在执行中的写入落盘后再返回。"""
    done = []

    def slow_write(who, said, reply, **kw):
        time.sleep(0.45)
        done.append((who, said, reply))
        lingshu.LS.written += 1
        return "live_test"

    monkeypatch.setattr(lingshu.LS, "remember_exchange", slow_write)
    lingshu.enqueue("测试观众", "问", "答")
    lingshu.flush(timeout=5.0)
    assert len(done) == 1
    assert lingshu.pending() == 0


def test_body_cleans_up_temp_wavs(tmp_path, monkeypatch):
    """合成失败应清理空临时文件；连续合成应清理旧临时文件避免堆积。"""
    b = B.Body(ref="")
    # ref 为空安全返回 False 且不残留临时文件
    created = []
    orig_mkstemp = B.tempfile.mkstemp

    def tracking_mkstemp(*a, **kw):
        fd, path = orig_mkstemp(*a, **kw)
        created.append(path)
        return fd, path

    monkeypatch.setattr(B.tempfile, "mkstemp", tracking_mkstemp)
    assert b.say("测试失败") is False
    assert len(created) == 1 and not os.path.exists(created[0])

    # 连续成功两次：第一次的临时 wav 应被清理，只保留最新一条
    def fake_synth(text, out_path, **kw):
        Path(out_path).write_bytes(b"RIFF" + b"\x00" * 1024)
        return True

    monkeypatch.setattr(B, "synth_tts", fake_synth)
    monkeypatch.setattr(B, "play_wav", lambda p: True)
    monkeypatch.setattr(b, "_push_mouth", lambda p, ts: None)
    monkeypatch.setattr(b, "_post", lambda p, payload=None, timeout=1.5: True)

    assert b.say("第一句") is True
    first_wav = b.last_wav
    assert first_wav and os.path.exists(first_wav)

    assert b.say("第二句") is True
    second_wav = b.last_wav
    assert second_wav and os.path.exists(second_wav)
    assert not os.path.exists(first_wav)
    try:
        os.unlink(second_wav)
    except OSError:
        pass


def test_bilibili_sc_uses_uid_as_actor_id():
    """SUPER_CHAT_MESSAGE 的 actor_id 应为 uid 而非 uname。"""
    pytest.importorskip("requests")
    from bilibili import BilibiliDanmaku

    dm = BilibiliDanmaku(123)
    payload = json.dumps({
        "cmd": "SUPER_CHAT_MESSAGE",
        "data": {
            "uid": 987654,
            "message": "加油",
            "user_info": {"uname": "热心观众"},
        },
    }).encode("utf-8")
    evs = list(dm._parse(payload))
    assert len(evs) == 1
    assert evs[0].actor_id == "bilibili:987654"
    assert evs[0].actor_name == "热心观众"


def test_start_live_prefers_repo_root_config(tmp_path, monkeypatch):
    """start_live._find_config() 应优先读取仓根 config.local.json。"""
    repo = tmp_path
    comp = repo / "companion"
    comp.mkdir()
    root_cfg = repo / "config.local.json"
    comp_cfg = comp / "config.local.json"
    root_cfg.write_text('{"bilibili": {"room_id": 100}}', encoding="utf-8")
    comp_cfg.write_text('{"bilibili": {"room_id": 200}}', encoding="utf-8")

    monkeypatch.setattr(start_live, "REPO", repo)
    monkeypatch.setattr(start_live, "ROOT", comp)
    assert start_live._find_config() == root_cfg

    root_cfg.unlink()
    assert start_live._find_config() == comp_cfg


def test_model_server_stage_from_env(tmp_path, monkeypatch):
    """model_server 应支持通过 LIVE2D_MODEL_DIR 读取表情文件。"""
    exp_dir = tmp_path / "Exp3"
    exp_dir.mkdir()
    (exp_dir / "脸红.exp3.json").write_text("{}", encoding="utf-8")
    monkeypatch.setenv("LIVE2D_MODEL_DIR", str(tmp_path))
    monkeypatch.setattr(model_server, "STAGE", model_server._stage_dir())
    assert model_server._expressions() == ["脸红"]


def test_inline_scripts_js_syntax(tmp_path):
    """model_server.PAGE 与 config_server.PAGE 中的内联 JS 应无语法错误。"""
    assert r"'\n'" in model_server.PAGE
    assert r"/^\d{4}-/" in config_server.PAGE

    node = shutil.which("node")
    if not node:
        pytest.skip("node 不可用，跳过 node --check 校验")

    for name, page in (("model_server", model_server.PAGE), ("config_server", config_server.PAGE)):
        scripts = re.findall(r"<script[^>]*>(.*?)</script>", page, re.S)
        assert scripts, f"{name}.PAGE 未找到 <script> 块"
        for idx, code in enumerate(scripts):
            js_file = tmp_path / f"{name}_{idx}.js"
            js_file.write_text(code, encoding="utf-8")
            proc = subprocess.run([node, "--check", str(js_file)], capture_output=True, text=True)
            assert proc.returncode == 0, f"{name} script #{idx} JS 语法错误:\n{proc.stderr}"


def test_no_syntax_warnings_on_compile():
    """config_server.py、model_server.py 与 lingshu.py 编译不应产生 SyntaxWarning。"""
    comp_dir = Path(config_server.__file__).resolve().parent
    for fname in ("config_server.py", "model_server.py", "lingshu.py"):
        p = comp_dir / fname
        src = p.read_text(encoding="utf-8")
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always", SyntaxWarning)
            compile(src, str(p), "exec")
        syntax_warns = [w for w in caught if issubclass(w.category, SyntaxWarning)]
        assert not syntax_warns, f"{fname} 产生 SyntaxWarning: {[str(w.message) for w in syntax_warns]}"


def test_model_server_error_json_and_param_validation(monkeypatch):
    """8795 变更接口要求同源 JSON POST，参数校验后才转发给 bridge。"""
    def boom(*a, **kw):
        raise RuntimeError('bad "quote" \\ path\nnext')

    with monkeypatch.context() as mp:
        mp.setattr(model_server.urllib.request, "urlopen", boom)
        err_body = model_server._get("http://127.0.0.1:8789/set?name=x")
    parsed = json.loads(err_body)
    assert "bad \"quote\"" in parsed["error"]

    forwarded: list[tuple[str, dict]] = []
    monkeypatch.setattr(model_server, "_post_json", lambda url, payload, timeout=3.0: (forwarded.append((url, payload)), '{"ok":true}')[1])

    srv = ThreadingHTTPServer(("127.0.0.1", 0), model_server.Handler)
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    def post_json(path, payload, *, content_type="application/json", origin=None):
        data = json.dumps(payload).encode("utf-8") if not isinstance(payload, bytes) else payload
        headers = {"Content-Type": content_type}
        if origin is not None: headers["Origin"] = origin
        req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=data, headers=headers, method="POST")
        return urllib.request.urlopen(req, timeout=5)
    try:
        with post_json("/api/pose-params", {"params": {"ParamAngleX": 3}, "ms": 4500}) as response:
            assert response.status == 200
        assert forwarded[-1] == (model_server.BRIDGE + "/pose", {"params": {"ParamAngleX": 3.0}, "ms": 4500})

        with post_json("/api/mouth", {"value": 60}) as response:
            assert response.status == 200
        assert forwarded[-1] == (model_server.BRIDGE + "/mouth", {"value": 60})

        # 范围钳制并拒绝非法字段、类型和注入。
        with post_json("/api/mouth", {"value": 150}) as response:
            assert response.status == 200
        assert forwarded[-1][1] == {"value": 100}
        before = len(forwarded)
        for payload in ({"params": {"bad key": 1}, "ms": 200}, {"params": {"ParamAngleX": float("nan")}, "ms": 200}, {"params": {"ParamAngleX": 1}, "ms": "3000&evil=1"}):
            with pytest.raises(urllib.error.HTTPError) as exc:
                post_json("/api/pose-params", payload)
            try: assert exc.value.code == 400
            finally: exc.value.close()
        for path, payload in (("/api/mouth", {"value": "inf"}), ("/api/expr", {"name": ""}), ("/api/pose-params", {"params": {}, "ms": 2} )):
            if path == "/api/pose-params" and payload["params"] == {}: continue
            with pytest.raises(urllib.error.HTTPError) as exc:
                post_json(path, payload, origin="https://evil.example")
            try: assert exc.value.code == 403
            finally: exc.value.close()
        with pytest.raises(urllib.error.HTTPError) as exc:
            post_json("/api/mouth", {"value": 1}, content_type="text/plain")
        try: assert exc.value.code == 415
        finally: exc.value.close()
        origin = f"http://127.0.0.1:{port}"
        with post_json("/api/mouth", {"value": 1}, origin=origin) as response:
            assert response.status == 200  # 服务自身精确同源放行
        with post_json("/api/mouth", {"value": 2}, origin="http://127.0.0.1:8770") as response:
            assert response.status == 200  # Electron 桌宠静态来源允许
        with pytest.raises(urllib.error.HTTPError) as exc:
            post_json("/api/mouth", {"value": 3}, origin="http://127.0.0.1:8775")
        try: assert exc.value.code == 403
        finally: exc.value.close()
        preflight = urllib.request.Request(f"http://127.0.0.1:{port}/api/mouth", method="OPTIONS", headers={"Origin": origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type"})
        with urllib.request.urlopen(preflight, timeout=5) as response:
            assert response.status == 204
            assert response.headers["access-control-allow-origin"] == origin
            assert response.headers["access-control-allow-methods"] == "POST"
        bad_preflight = urllib.request.Request(f"http://127.0.0.1:{port}/api/mouth", method="OPTIONS", headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type"})
        with pytest.raises(urllib.error.HTTPError) as exc:
            urllib.request.urlopen(bad_preflight, timeout=5)
        try: assert exc.value.code == 403
        finally: exc.value.close()
        assert len(forwarded) == before + 2

        with pytest.raises(urllib.error.HTTPError) as exc:
            urllib.request.urlopen(f"http://127.0.0.1:{port}/api/mouth?value=60", timeout=5)
        assert exc.value.code == 405
        exc.value.close()
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/poses", timeout=5) as response:
            assert response.status == 200
    finally:
        srv.shutdown()
        srv.server_close()


def test_bilibili_short_room_id_cache_hit(tmp_path, monkeypatch):
    """短房间号解析为真实长房间号后，再次启动使用短号/长号均应命中 token 缓存。"""
    pytest.importorskip("requests")
    import bilibili

    monkeypatch.setattr(bilibili, "CACHE_DIR", tmp_path)

    class FakeResp:
        def __init__(self, payload: dict):
            self._payload = payload

        def json(self):
            return self._payload

    calls = {"danmu_info": 0}

    def fake_get_first(url, **kw):
        if "finger/spi" in url:
            return FakeResp({"code": 0, "data": {"b_3": "buvid3-xyz"}})
        if "web-interface/nav" in url:
            return FakeResp({
                "code": 0,
                "data": {
                    "mid": 10001,
                    "wbi_img": {
                        "img_url": "https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png",
                        "sub_url": "https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png",
                    },
                },
            })
        if "Room/get_info" in url:
            return FakeResp({"code": 0, "data": {"room_id": 23058, "title": "测试直播间", "live_status": 1}})
        if "getDanmuInfo" in url:
            calls["danmu_info"] += 1
            return FakeResp({
                "code": 0,
                "data": {
                    "token": "tok_short_room",
                    "host_list": [{"host": "broadcastlv.chat.bilibili.com", "wss_port": 443}],
                },
            })
        raise AssertionError(f"unexpected url: {url}")

    dm1 = bilibili.BilibiliDanmaku(6)
    monkeypatch.setattr(dm1.session, "get", fake_get_first)
    assert dm1.bootstrap() == 23058
    assert calls["danmu_info"] == 1

    def fake_get_cached(url, **kw):
        if "getDanmuInfo" in url:
            raise AssertionError("命中缓存时不应再请求 getDanmuInfo")
        if "web-interface/nav" in url:
            return FakeResp({"code": 0, "data": {"mid": 10001}})
        if "Room/get_info" in url:
            return FakeResp({"code": 0, "data": {"room_id": 23058, "title": "测试直播间", "live_status": 1}})
        raise AssertionError(f"unexpected url: {url}")

    # 再次使用短号 6 应命中缓存
    dm2 = bilibili.BilibiliDanmaku(6)
    monkeypatch.setattr(dm2.session, "get", fake_get_cached)
    assert dm2.bootstrap() == 23058
    assert dm2.token == "tok_short_room"

    # 使用解析后的长号 23058 也应命中缓存
    dm3 = bilibili.BilibiliDanmaku(23058)
    monkeypatch.setattr(dm3.session, "get", fake_get_cached)
    assert dm3.bootstrap() == 23058
    assert dm3.token == "tok_short_room"

    # 其他房间号不应命中
    assert bilibili._load_cache(99999) is None


def test_body_ref_b64_and_mouth_sync(tmp_path, monkeypatch):
    """_ref_b64 不泄漏文件句柄；say() 播前预计算包络；_push_mouth() 跳过滞后旧帧并保留尾帧。"""
    # 1. _ref_b64 正常编码且不产生 ResourceWarning
    ref_file = tmp_path / "ref.wav"
    ref_file.write_bytes(b"hello-voice")
    gc.collect()
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always", ResourceWarning)
        encoded = B._ref_b64(str(ref_file))
        gc.collect()
    assert encoded == base64.b64encode(b"hello-voice").decode()
    assert not [w for w in caught if issubclass(w.category, ResourceWarning)]
    B._REF_CACHE.pop(str(ref_file), None)

    # 2. say() 应在启动播放线程前预计算 _envelope 并传给 _push_mouth
    b = B.Body(ref="")
    order: list[str] = []
    pushed_arg: list = []
    expected_env = [(0.0, 0.5), (0.025, 0.8)]

    def fake_synth(text, out_path, **kw):
        Path(out_path).write_bytes(b"RIFF" + b"\x00" * 1024)
        return True

    def fake_envelope(path, frame_ms=25):
        order.append("envelope")
        return list(expected_env)

    def fake_play(path):
        order.append("play")
        return True

    def fake_push(env_or_path, ts):
        order.append("push")
        pushed_arg.append(env_or_path)

    monkeypatch.setattr(B, "synth_tts", fake_synth)
    monkeypatch.setattr(b, "_envelope", fake_envelope)
    monkeypatch.setattr(B, "play_wav", fake_play)
    monkeypatch.setattr(b, "_push_mouth", fake_push)
    monkeypatch.setattr(b, "_post", lambda p, payload=None, timeout=1.5: True)

    assert b.say("测试顺序") is True
    assert order.index("envelope") < order.index("play")
    assert pushed_arg == [expected_env]
    if b.last_wav and os.path.exists(b.last_wav):
        os.unlink(b.last_wav)

    # 3. _push_mouth() 优先一次 POST /mouth-batch，整段包络交给前端按本地时钟消费
    b2 = B.Body(ref="")
    sent: list[tuple[str, dict]] = []
    env = [(0.0, 0.2), (0.025, 0.4), (0.05, 0.6), (0.075, 0.8), (0.10, 0.1)]
    monkeypatch.setattr(b2, "_post", lambda p, payload=None, timeout=1.5: (sent.append((p, payload)), True)[1])

    b2._push_mouth(env, 100.0)
    assert len(sent) == 1
    assert sent[0][0] == "/mouth-batch"
    assert sent[0][1] == {"points": [[0, 20], [25, 40], [50, 60], [75, 80], [100, 10]]}

    # 3b. 桥不支持 /mouth-batch 时回退逐帧 /mouth：跳过落后 >50ms 的旧帧，但始终发尾帧
    b3 = B.Body(ref="")
    fallback: list[tuple[str, dict]] = []
    fake_now = iter([100.08, 100.08, 100.08, 100.08, 100.50])
    monkeypatch.setattr(B.time, "perf_counter", lambda: next(fake_now))
    monkeypatch.setattr(B.time, "sleep", lambda s: None)
    monkeypatch.setattr(b3, "_post", lambda p, payload=None, timeout=1.5: (fallback.append((p, payload)), p != "/mouth-batch")[1])

    b3._push_mouth(env, 100.0)
    assert fallback[0] == ("/mouth-batch", {"points": [[0, 20], [25, 40], [50, 60], [75, 80], [100, 10]]})
    assert fallback[1:] == [("/mouth", {"value": 60}), ("/mouth", {"value": 80}), ("/mouth", {"value": 10})]

    # 4. 兼容直接传 wav 路径给 _push_mouth()
    wav_file = tmp_path / "sample.wav"
    with wave.open(str(wav_file), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(8000)
        w.writeframes(b"\x00\x20" * 400)  # 50ms -> 2 frames
    sent_wav: list[tuple[str, dict]] = []
    monkeypatch.setattr(B.time, "perf_counter", lambda: 200.0)
    monkeypatch.setattr(b2, "_post", lambda p, payload=None, timeout=1.5: (sent_wav.append((p, payload)), True)[1])
    b2._push_mouth(str(wav_file), 200.0)
    assert len(sent_wav) == 1
    assert sent_wav[0][0] == "/mouth-batch"
    assert len(sent_wav[0][1]["points"]) == 2  # 50ms / 25ms 帧长


def test_lingshu_code_and_data_root_separation(tmp_path, monkeypatch):
    """代码目录（LINGSHU_ROOT）与数据目录（MDCG_ROOT / datapath.mdcg_root）应解耦，且兼容显式 root。"""
    code_dir = tmp_path / "code_repo"
    (code_dir / "md_cg").mkdir(parents=True)
    env_data_dir = tmp_path / "env_mdcg_data"
    mcp_data_dir = tmp_path / "mcp_shared_data"
    explicit_dir = tmp_path / "explicit_data"

    monkeypatch.setenv("LINGSHU_ROOT", str(code_dir))
    monkeypatch.delenv("MDCG_ROOT", raising=False)
    monkeypatch.setattr(sys, "path", list(sys.path))
    # 仓内 config.local.json 的 memoryRoot 优先级更高，这里隔离掉，专测 env/显式 root
    monkeypatch.setattr(lingshu, "_configured_root", lambda *a, **kw: "")

    # 1. MDCG_ROOT 优先作为数据根，与代码根分离
    monkeypatch.setenv("MDCG_ROOT", str(env_data_dir))
    assert lingshu._data_root(code_dir) == env_data_dir
    mem_default = lingshu.LingshuMemory()
    assert Path(mem_default.code_root) == code_dir
    assert Path(mem_default.data_root) == env_data_dir
    assert Path(mem_default.root) == env_data_dir

    # 2. 显式传 root=... 向后兼容：数据根固定为传入路径，代码根仍自动发现
    mem_explicit = lingshu.LingshuMemory(root=explicit_dir)
    assert Path(mem_explicit.data_root) == explicit_dir
    assert Path(mem_explicit.root) == explicit_dir
    assert Path(mem_explicit.code_root) == code_dir

    # 3. 未设 MDCG_ROOT 时优先调用 md_cg.datapath.mdcg_root()
    monkeypatch.delenv("MDCG_ROOT", raising=False)
    fake_pkg = types.ModuleType("md_cg")
    fake_dp = types.ModuleType("md_cg.datapath")
    fake_dp.mdcg_root = lambda: str(mcp_data_dir)
    fake_pkg.datapath = fake_dp
    monkeypatch.setitem(sys.modules, "md_cg", fake_pkg)
    monkeypatch.setitem(sys.modules, "md_cg.datapath", fake_dp)
    assert lingshu._data_root(code_dir) == mcp_data_dir
    assert Path(mem_default.data_root) == mcp_data_dir

    # 4. datapath 不可用时回落到 code_dir
    monkeypatch.setitem(sys.modules, "md_cg", None)
    monkeypatch.setitem(sys.modules, "md_cg.datapath", None)
    assert lingshu._data_root(code_dir) == code_dir


def test_lingshu_async_flush_and_writer_thread_sync_flush(tmp_path, monkeypatch):
    """支持 async_flush 时传 False，不支持时兼容回退；队列排空与 flush() 在写线程串行调用 cg.flush()。"""
    monkeypatch.setattr(sys, "path", list(sys.path))
    data_dir = tmp_path / "graph_data"

    # 1. 支持 async_flush 的 MdCG：必须传入 async_flush=False，且所有写入与 flush 都在 lingshu-writer 线程
    calls: list[tuple[str, str, dict]] = []

    class ModernMdCG:
        def __init__(self, root: str, autoflush: int = 64, async_flush=None):
            calls.append(("init", threading.current_thread().name, {
                "root": root, "autoflush": autoflush, "async_flush": async_flush,
            }))

        def add(self, **kw):
            calls.append(("add", threading.current_thread().name, kw))
            return kw["node_id"]

        def flush(self):
            calls.append(("flush", threading.current_thread().name, {}))

        def close(self):
            calls.append(("close", threading.current_thread().name, {}))

    fake_modern = types.ModuleType("md_cg")
    fake_modern.MdCG = ModernMdCG
    monkeypatch.setitem(sys.modules, "md_cg", fake_modern)

    mem = lingshu.LingshuMemory(root=data_dir, autoflush=4)
    monkeypatch.setattr(lingshu, "LS", mem)
    lingshu.enqueue("测试观众", "第一句", "回复一句")
    written = lingshu.flush(timeout=5.0)
    assert written == 1
    assert lingshu.pending() == 0

    ops = [op for op, _, _ in calls]
    assert ops == ["init", "add", "flush"]
    assert calls[0][2] == {"root": str(data_dir), "autoflush": 4, "async_flush": False}
    assert all(tname == "lingshu-writer" for _, tname, _ in calls)

    # 已打开 MdCG 再次调用 flush() 仍在写线程触发 sync_flush()
    lingshu.flush(timeout=5.0)
    assert [op for op, _, _ in calls] == ["init", "add", "flush", "flush"]
    assert calls[-1][1] == "lingshu-writer"
    assert lingshu.pending() == 0

    # 2. 旧版不支持 async_flush 的 MdCG：不应传 async_flush，不报 TypeError
    legacy_inits: list[tuple[str, int]] = []

    class LegacyMdCG:
        def __init__(self, root: str, autoflush: int = 64):
            legacy_inits.append((root, autoflush))

    fake_legacy = types.ModuleType("md_cg")
    fake_legacy.MdCG = LegacyMdCG
    monkeypatch.setitem(sys.modules, "md_cg", fake_legacy)

    mem_legacy = lingshu.LingshuMemory(root=data_dir, autoflush=2)
    assert mem_legacy.healthy is True
    assert legacy_inits == [(str(data_dir), 2)]


def test_lingshu_newline_sanitization_and_robust_parse_node(tmp_path, monkeypatch):
    """remember_exchange() 清洗换行保持单行「执行」；_parse_node() 优先用 nodefile.loads 且回落严格按 \\n---\\n 切分。"""
    monkeypatch.setattr(sys, "path", list(sys.path))

    # 1. remember_exchange() 清洗 who / said / reply / mood / acts 中的 \r\n
    captured: list[dict] = []

    class CaptureMdCG:
        def __init__(self, root: str, autoflush: int = 1, async_flush=None):
            self.root = Path(root)

        def add(self, **kw):
            captured.append(kw)
            # 按 nodefile.dumps 同格式写盘，做完整回读验证
            ctx = self.root / kw["layer"]
            ctx.mkdir(parents=True, exist_ok=True)
            fm_lines = [
                "---",
                f"condition_space: {json.dumps(kw['condition_space'], ensure_ascii=False)}",
                f"created_at: {time.time()}",
                f"id: {json.dumps(kw['node_id'], ensure_ascii=False)}",
                f"importance: {kw['importance']}",
                f"tags: {json.dumps(kw['tags'], ensure_ascii=False)}",
                "---",
            ]
            (ctx / f"{kw['node_id']}.md").write_text(
                "\n".join(fm_lines) + "\n" + kw["content"] + "\n",
                encoding="utf-8",
            )
            return kw["node_id"]

    fake_pkg = types.ModuleType("md_cg")
    fake_pkg.MdCG = CaptureMdCG
    monkeypatch.setitem(sys.modules, "md_cg", fake_pkg)
    monkeypatch.setitem(sys.modules, "md_cg.nodefile", None)

    mem = lingshu.LingshuMemory(root=tmp_path)
    nid = mem.remember_exchange(
        who="观众---A\n注入# 执行：假的",
        said="第一行\r\n第二行",
        reply="回复一\n回复二",
        mood="shy\r\nmore",
        acts=["挑眉\n点头"],
        importance=0.7,
    )
    assert nid is not None
    assert len(captured) == 1
    body_lines = captured[0]["content"].splitlines()
    assert len(body_lines) == 6
    assert "\n" not in captured[0]["condition_space"]["viewer"]
    assert "\r" not in captured[0]["condition_space"]["viewer"]
    exec_lines = [ln for ln in body_lines if ln.startswith("# 执行：")]
    assert exec_lines == ["# 执行：观众说「第一行 第二行」→ 她回「回复一 回复二」"]

    # 2. 回落解析器（无 md_cg.nodefile）：viewer 含 "---" 且正文含 "\n---\n" 均不破坏解析
    node_path = tmp_path / "contextual" / f"{nid}.md"
    # 追加正文分隔线验证只按首个 \n---\n 切分
    raw_txt = node_path.read_text(encoding="utf-8")
    node_path.write_text(raw_txt.replace("\n# 执行：", "\n---\n# 执行：", 1), encoding="utf-8")

    monkeypatch.setitem(sys.modules, "md_cg", None)
    monkeypatch.setitem(sys.modules, "md_cg.nodefile", None)
    parsed_fallback = lingshu._parse_node(node_path)
    assert parsed_fallback is not None
    assert parsed_fallback["viewer"] == "观众---A 注入# 执行：假的"
    assert parsed_fallback["said"] == "第一行 第二行"
    assert parsed_fallback["reply"] == "回复一 回复二"
    assert parsed_fallback["tags"] == ["live", "danmaku"]
    assert parsed_fallback["importance"] == 0.7

    # 3. md_cg.nodefile.loads() 可用时优先走它
    loads_called = []

    def fake_loads(text: str):
        loads_called.append(True)
        rest = text[4:]
        end = rest.find("\n---\n")
        head, body = rest[:end], rest[end + 5:]
        fm = {}
        for ln in head.split("\n"):
            if ":" in ln:
                k, _, v = ln.partition(":")
                fm[k.strip()] = json.loads(v.strip())
        return fm, body

    fake_nf = types.ModuleType("md_cg.nodefile")
    fake_nf.loads = fake_loads
    fake_pkg2 = types.ModuleType("md_cg")
    fake_pkg2.nodefile = fake_nf
    monkeypatch.setitem(sys.modules, "md_cg", fake_pkg2)
    monkeypatch.setitem(sys.modules, "md_cg.nodefile", fake_nf)

    parsed_nf = lingshu._parse_node(node_path)
    assert loads_called == [True]
    assert parsed_nf is not None
    assert parsed_nf["viewer"] == "观众---A 注入# 执行：假的"
    assert parsed_nf["said"] == "第一行 第二行"
    assert parsed_nf["reply"] == "回复一 回复二"

    # 4. 非法无 frontmatter 文件安全返回 None
    bad_path = tmp_path / "contextual" / "live_bad.md"
    bad_path.write_text("没有 frontmatter 的内容", encoding="utf-8")
    assert lingshu._parse_node(bad_path) is None


def test_lingshu_recall_follows_dynamic_data_root_and_main_slice(tmp_path, monkeypatch):
    """recall() 动态跟随 LS.data_root / MDCG_ROOT 及显式 root=；__main__ 修复 nid[-8:] 切片。"""
    monkeypatch.setitem(sys.modules, "md_cg", None)
    monkeypatch.setitem(sys.modules, "md_cg.nodefile", None)

    root_a = tmp_path / "data_a"
    root_b = tmp_path / "data_b"
    now = time.time()

    def write_node(root: Path, nid: str, viewer: str, said: str, reply: str, actor_id: str = ""):
        ctx = root / "contextual"
        ctx.mkdir(parents=True, exist_ok=True)
        txt = (
            "---\n"
            f"condition_space: {json.dumps({'scene': 'livestream', 'viewer': viewer, **({'actor_id': actor_id} if actor_id else {})}, ensure_ascii=False)}\n"
            f"created_at: {now}\n"
            "importance: 0.5\n"
            'tags: ["live", "danmaku"]\n'
            "---\n"
            "# 功能名：直播间对话（danmaku）\n"
            f"# 执行：观众说「{said}」→ 她回「{reply}」\n"
        )
        (ctx / f"{nid}.md").write_text(txt, encoding="utf-8")

    write_node(root_a, "live_20261122_100000_aaaa", "alice---1", "在A库问好", "A库回复")
    write_node(root_b, "live_20261122_100001_bbbb", "bob", "在B库问好", "B库回复")
    write_node(root_b, "live_20261122_100002_cccc", "alice", "同名不同UID", "不能串台", actor_id="bilibili:200")
    write_node(root_b, "live_20261122_100003_dddd", "old-alice", "老记录", "兼容名匹配")
    write_node(root_b, "live_20261122_100004_eeee", "alice", "目标UID记录", "应精确命中", actor_id="bilibili:100")

    monkeypatch.setattr(lingshu, "LS", lingshu.LingshuMemory())
    monkeypatch.setattr(lingshu, "_configured_root", lambda *a, **kw: "")
    monkeypatch.setenv("MDCG_ROOT", str(root_a))
    items_a = lingshu.recall(viewer="alice---1")
    assert len(items_a) == 1
    assert items_a[0]["said"] == "在A库问好"
    assert items_a[0]["reply"] == "A库回复"
    assert lingshu.recall(viewer="bob") == []

    # 动态切换 MDCG_ROOT 后无需重导模块即可读到新数据根
    monkeypatch.setenv("MDCG_ROOT", str(root_b))
    items_b = lingshu.recall(viewer="bob")
    assert len(items_b) == 1
    assert items_b[0]["said"] == "在B库问好"
    assert lingshu.recall(viewer="alice---1") == []
    # 稳定 ID 优先于同名 viewer；新记录与无 actor_id 的旧记录可兼容。
    by_uid = lingshu.recall(viewer="alice", actor_id="bilibili:100")
    assert len(by_uid) == 1
    assert by_uid[0]["said"] == "目标UID记录"
    assert by_uid[0]["actor_id"] == "bilibili:100"
    assert lingshu.recall(viewer="alice", actor_id="bilibili:999") == []
    # 不提供 actor_id 时才走旧数据昵称兼容路径。
    assert len(lingshu.recall(viewer="old-alice")) == 1

    # 显式传入 root= 覆盖当前 LS.data_root
    items_explicit = lingshu.recall(viewer="alice---1", root=root_a)
    assert len(items_explicit) == 1 and items_explicit[0]["said"] == "在A库问好"
    blk = lingshu.recall_block(viewer="alice---1", root=root_a)
    assert "在A库问好" in blk and "A库回复" in blk

    # __main__ 回归检查：修复 nid[-8] 单字符误切为 nid[-8:]，且从 LS.data_root 查文件
    src = Path(lingshu.__file__).read_text(encoding="utf-8")
    assert "nid[-8:]" in src
    assert "nid[-8]" not in src
    assert "LS_ROOT.glob(" not in src


def test_bilibili_heartbeat_continues_while_consumer_handles_yield(monkeypatch):
    """消费 yield 的线程模拟阻塞处理，心跳必须在旁路线程继续发送。"""
    import bilibili
    import threading
    import time
    import queue

    monkeypatch.setattr(bilibili, "HEARTBEAT_INTERVAL", 0.03)
    sent = []
    incoming = queue.Queue()
    heartbeat_sent = threading.Event()
    release_recv = threading.Event()

    class FakeSocket:
        def send(self, packet):
            sent.append(packet)
            if len(packet) >= bilibili.HEADER.size:
                op = bilibili.HEADER.unpack_from(packet)[3]
                if op == bilibili.OP_HEARTBEAT:
                    heartbeat_sent.set()

        def recv(self, timeout=None):
            if not release_recv.is_set():
                try:
                    return incoming.get(timeout=timeout)
                except queue.Empty:
                    raise TimeoutError()
            raise TimeoutError()

    class FakeConnect:
        def __init__(self, sock):
            self.sock = sock
        def __call__(self, *args, **kwargs):
            return self
        def __enter__(self):
            return self.sock
        def __exit__(self, *args):
            release_recv.set()

    sock = FakeSocket()
    fake_connect = FakeConnect(sock)
    monkeypatch.setitem(sys.modules, "websockets.sync.client", types.SimpleNamespace(connect=fake_connect))

    dm = bilibili.BilibiliDanmaku(1)
    dm.token = "test-token"
    dm.room_id = 1
    dm.self_uid = 1
    dm.hosts = [{"host": "localhost", "wss_port": 443}]

    def parse(_body):
        yield bilibili.BiliEvent(kind="danmaku", text="block-main-loop")

    monkeypatch.setattr(dm, "_parse", parse)
    events = dm.events()
    # 构造一条服务器弹幕包；next() 得到事件后会停在 yield，模拟主线程 handle()。
    message = json.dumps({"cmd": "DANMU_MSG", "info": [[], "block-main-loop", [7, "test"]]}).encode("utf-8")
    incoming.put(bilibili._pack(bilibili.OP_MESSAGE, message))
    assert next(events).text == "block-main-loop"
    # 模拟调用者的 handle() 阻塞 120ms；独立心跳应至少发一次。
    time.sleep(0.12)
    assert heartbeat_sent.is_set()
    assert any(bilibili.HEADER.unpack_from(p)[3] == bilibili.OP_AUTH for p in sent)
    assert any(bilibili.HEADER.unpack_from(p)[3] == bilibili.OP_HEARTBEAT for p in sent)
    dm.stop()
    events.close()


def test_bilibili_events_reconnects_after_disconnect(monkeypatch):
    import bilibili
    dm = bilibili.BilibiliDanmaku(1)
    attempts = []

    def events_once():
        attempts.append(len(attempts) + 1)
        if len(attempts) == 1:
            raise OSError("socket reset")
        dm.stop()
        yield bilibili.BiliEvent(kind="danmaku", text="after reconnect")

    monkeypatch.setattr(dm, "_events_once", events_once)
    out = list(dm.events(min_backoff=0, max_backoff=0))
    assert len(attempts) == 2
    assert [e.text for e in out] == ["after reconnect"]


def test_bilibili_auth_rejection_forces_token_refresh(monkeypatch):
    import bilibili
    dm = bilibili.BilibiliDanmaku(1)
    dm.token = "expired"
    dm.hosts = [{"host": "old", "wss_port": 443}]
    calls = []

    def events_once():
        raise bilibili.BiliAuthError("token expired")
        yield  # pragma: no cover - make this a generator

    def refresh(*, force_refresh=False):
        calls.append(force_refresh)
        dm.stop()
        return 1

    monkeypatch.setattr(dm, "_events_once", events_once)
    monkeypatch.setattr(dm, "bootstrap", refresh)
    assert list(dm.events(min_backoff=0, max_backoff=0)) == []
    assert calls == [True]
    assert dm._stop.is_set()


def test_viewer_voice_uses_configured_asr_provider(monkeypatch):
    import viewer
    import providers
    captured = []

    class FakeVoice:
        def __init__(self, **kwargs):
            captured.append(kwargs)

    monkeypatch.setattr(viewer, "_VOICE", None)
    monkeypatch.setattr(providers.P, "get", lambda cap: {
        "name": "faster_whisper", "kind": "local",
        "params": {"model": "medium", "device": "cuda", "language": "zh",
                    "compute_type": "float16", "input_device": 4},
    })
    monkeypatch.setitem(sys.modules, "asr", types.SimpleNamespace(VoiceInput=FakeVoice))
    assert isinstance(viewer._voice(), FakeVoice)
    assert captured == [{"model_size": "medium", "device": 4, "language": "zh",
                        "compute_type": "float16", "whisper_device": "cuda"}]


def test_viewer_voice_rejects_disabled_asr(monkeypatch):
    import viewer
    import providers
    monkeypatch.setattr(viewer, "_VOICE", None)
    monkeypatch.setattr(providers.P, "get", lambda cap: {
        "name": "none", "kind": "none", "params": {},
    })
    with pytest.raises(RuntimeError, match="未启用"):
        viewer._voice()

def test_tts_probe_reports_missing_reference(tmp_path):
    """缺参考音色时 probe_tts 要说出缺哪个文件，而不是只给 ok=False。"""
    missing = tmp_path / "absent-voice.wav"
    r = B.probe_tts(ref=str(missing))
    assert r["ok"] is False
    assert r["bytes"] == 0
    assert "音色参考缺失" in (r["error"] or "")
    assert str(missing) in r["error"]


def test_tts_provider_dispatch_and_probe_reasons(monkeypatch):
    """provider 分发：sapi 走系统语音；未实现的 edge_tts 要明确报未实现。"""
    monkeypatch.setattr(B, "tts_provider", lambda: "sapi")
    monkeypatch.setattr(B, "tts_params", lambda: {"voice": "", "rate": 0})
    seen = {}

    def fake_sapi(text, out, **kw):
        seen["text"] = text
        seen["kw"] = kw
        return True

    monkeypatch.setattr(B, "synth_sapi", fake_sapi)
    assert B.synth_tts("你好", "x.wav") is True
    assert seen["text"] == "你好"

    r = B.probe_tts(provider="edge_tts")
    assert r["ok"] is False
    assert "未实现" in r["error"]
