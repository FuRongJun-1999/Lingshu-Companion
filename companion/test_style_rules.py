# -*- coding: utf-8 -*-
"""防八股：规则进提示、命中能检出、正常话不误报。"""
from __future__ import annotations

import persona
import style_rules


def test_flags_detects_ai_boilerplate():
    hits = style_rules.flags("作为 AI，我无法完成这个请求。希望这些对你有帮助！")
    assert "作为 AI" in hits
    assert "希望这些对你有帮助" in hits


def test_flags_clean_text_has_no_hits():
    assert style_rules.flags("晚安呀，睡吧。") == []
    assert style_rules.flags("") == []


def test_style_rules_injected_into_system_prompt():
    msgs = persona.build_messages("你好", actor_name="测试")
    system = msgs[0]["content"]
    assert "别像 AI" in system
    # 规则要排在动作约定之前，先说话再演
    assert system.index("别像 AI") < system.index("动作与心情怎么写")
