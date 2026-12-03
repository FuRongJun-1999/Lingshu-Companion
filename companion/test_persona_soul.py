# -*- coding: utf-8 -*-
"""自我与工作身份分开：可缇只在直播通道叠加，不是自我。"""
from __future__ import annotations

import persona


def test_soul_is_the_self(tmp_path, monkeypatch):
    soul = tmp_path / "soul.md"
    soul.write_text("我是灵枢。这是我的自我。", encoding="utf-8")
    monkeypatch.setenv("LINGSHU_SOUL", str(soul))
    text = persona._soul()
    assert "我是灵枢" in text
    assert "我是鲸鱼娘" not in text


def test_constitution_is_the_work_identity(monkeypatch):
    body = persona._constitution()
    assert "可缇" in body
    assert "这不是我的自我" in body


def test_chat_channel_has_no_work_identity(monkeypatch):
    monkeypatch.setattr(persona, "PERSONA", "我是灵枢。")
    monkeypatch.setattr(persona, "KETI_WORK", "我是可缇，一位女仆主播。")
    system = persona.build_messages("你好")[0]["content"]
    assert "我是灵枢" in system
    assert "可缇" not in system
    assert "工作身份" not in system


def test_live_channel_adds_work_identity(monkeypatch):
    monkeypatch.setattr(persona, "PERSONA", "我是灵枢。")
    monkeypatch.setattr(persona, "KETI_WORK", "我是可缇，一位女仆主播。")
    system = persona.build_messages("你好", channel="live")[0]["content"]
    assert "我是灵枢" in system
    assert "工作身份" in system
    assert "可缇" in system
    # 自我在前，工作身份在后
    assert system.index("我是灵枢") < system.index("工作身份")
