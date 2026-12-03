# -*- coding: utf-8 -*-
"""qq_body 的离线测试：只验证「文字 → 表情/姿态/是否出声」的决策，不连 bridge。"""
from __future__ import annotations

import qq_body


def _recorder(monkeypatch):
    calls = []
    monkeypatch.setattr(qq_body.QQBody, "_post",
                        lambda self, path, payload: (calls.append((path, payload)), True)[1])
    monkeypatch.setattr(qq_body.QQBody, "_speak",
                        lambda self, text: (calls.append(("speak", text)), True)[1])
    return calls


def test_react_sends_pose_and_known_expression(monkeypatch):
    calls = _recorder(monkeypatch)
    speaker = qq_body.QQBody(speak_private=False)
    assert speaker.react("我今天好开心呀", "private") is True
    assert calls[0][0] == "/pose"
    assert calls[0][1]["params"]["ParamEyeBallX"] == 0.0
    kinds = [c[0] for c in calls]
    assert "/set" in kinds
    assert "speak" not in kinds


def test_group_is_silent_by_default(monkeypatch):
    calls = _recorder(monkeypatch)
    speaker = qq_body.QQBody(speak_private=True, speak_group=False)
    speaker.react("群里随便说一句", "group")
    assert "speak" not in [c[0] for c in calls]


def test_private_speaks_when_enabled(monkeypatch):
    calls = _recorder(monkeypatch)
    speaker = qq_body.QQBody(speak_private=True)
    speaker.react("在吗", "private")
    assert "speak" in [c[0] for c in calls]


def test_expression_only_from_mapping(monkeypatch):
    _recorder(monkeypatch)
    speaker = qq_body.QQBody()
    monkeypatch.setattr(speaker, "_expressions", set())
    assert speaker.expression_for("我好开心") == ""


def test_empty_text_does_nothing(monkeypatch):
    calls = _recorder(monkeypatch)
    speaker = qq_body.QQBody()
    assert speaker.react("", "private") is False
    assert calls == []
