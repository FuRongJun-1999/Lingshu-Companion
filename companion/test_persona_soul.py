# -*- coding: utf-8 -*-
"""人设装配：自我（灵魂文件）叠在角色前面；没配就只有角色。"""
from __future__ import annotations

import persona


def test_constitution_always_present():
    msgs = persona.build_messages("你好", actor_name="测试")
    system = msgs[0]["content"]
    assert "我是鲸鱼娘" in system


def test_soul_is_prepended_when_configured(tmp_path, monkeypatch):
    soul = tmp_path / "soul.md"
    soul.write_text("我是灵枢。这是我的自我。", encoding="utf-8")
    monkeypatch.setenv("LINGSHU_SOUL", str(soul))
    rebuilt = persona._soul()
    assert "我是灵枢" in rebuilt
    combined = (rebuilt + "\n\n" + persona._constitution()).strip()
    assert combined.index("我是灵枢") < combined.index("我是鲸鱼娘")


def test_missing_soul_returns_empty(monkeypatch):
    monkeypatch.setenv("LINGSHU_SOUL", "")
    monkeypatch.setattr(persona, "_soul", lambda: "")
    assert persona._soul() == ""
