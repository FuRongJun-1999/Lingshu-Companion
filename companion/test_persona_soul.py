# -*- coding: utf-8 -*-
"""人设以灵魂文件为准；没配时才用 CONSTITUTION.md 兜底。"""
from __future__ import annotations

import persona


def test_returns_soul_when_configured(tmp_path, monkeypatch):
    soul = tmp_path / "soul.md"
    soul.write_text("我是灵枢。这是我的自我。", encoding="utf-8")
    monkeypatch.setenv("LINGSHU_SOUL", str(soul))
    text = persona._soul()
    assert "我是灵枢" in text
    # 灵魂文件为准：不叠加另一个身份（可缇）的直播设定
    assert "我是鲸鱼娘" not in text


def test_fallback_to_constitution_without_soul(monkeypatch):
    monkeypatch.setenv("LINGSHU_SOUL", "")
    monkeypatch.setattr(persona, "_soul", lambda: "")
    assert "我是鲸鱼娘" in persona._constitution()


def test_built_messages_use_soul_when_present(tmp_path, monkeypatch):
    soul = tmp_path / "soul.md"
    soul.write_text("我是灵枢。", encoding="utf-8")
    monkeypatch.setenv("LINGSHU_SOUL", str(soul))
    monkeypatch.setattr(persona, "SOUL", "我是灵枢。")
    monkeypatch.setattr(persona, "PERSONA", "我是灵枢。")
    system = persona.build_messages("你好")[0]["content"]
    assert "我是灵枢" in system
