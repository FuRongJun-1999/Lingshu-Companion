# -*- coding: utf-8 -*-
"""记忆网关：状态过滤、去重、排序、预算、引用清单。"""
from __future__ import annotations

import context_gateway as gw


def _card(key, text, *, source="lingshu", status="active", conf="observed", prio=0):
    return gw.Card(key=key, title=key, text=text, source=source,
                   status=status, confidence=conf, priority=prio)


def test_sealed_and_quarantined_are_dropped():
    out = gw.gate([_card("a", "正常"), _card("b", "封存", status="sealed"),
                   _card("c", "隔离", status="quarantined")])
    assert "正常" in out["block"]
    assert "封存" not in out["block"] and "隔离" not in out["block"]
    reasons = dict(out["dropped"])
    assert reasons["b"].startswith("status") and reasons["c"].startswith("status")


def test_duplicate_text_kept_once():
    out = gw.gate([_card("a", "同一句"), _card("b", "同一句")])
    assert out["block"].count("同一句") == 1
    assert ("b", "duplicate") in out["dropped"]


def test_budget_drops_whole_cards():
    cards = [_card("a", "甲" * 40), _card("b", "乙" * 40)]
    out = gw.gate(cards, budget_chars=60)
    assert len(out["citations"]) == 1
    assert ("b", "budget") in out["dropped"]


def test_priority_then_source_then_confidence():
    low = _card("low", "低", source="lingshu", conf="observed")
    high = _card("high", "高", source="profile", conf="confirmed")
    out = gw.gate([low, high], budget_chars=200)
    assert [c["key"] for c in out["citations"]] == ["high", "low"]


def test_empty_block_when_nothing():
    out = gw.gate([])
    assert out["block"] == "" and out["citations"] == []
