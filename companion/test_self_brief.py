# -*- coding: utf-8 -*-
"""五要素简报：有文件就出块、缺文件跳过、最近说过能取到、总量受控。"""
from __future__ import annotations

import self_brief


def _write(tmp_path, name, text):
    d = tmp_path / "persona"
    d.mkdir(exist_ok=True)
    (d / name).write_text(text, encoding="utf-8")
    return d


def test_sections_from_files(tmp_path, monkeypatch):
    d = _write(tmp_path, "values.md", "- 怕被看轻，但不承认")
    _write(tmp_path, "goals.md", "- 把直播撑下去")
    monkeypatch.setattr(self_brief, "PERSONA_DIR", d)
    monkeypatch.setattr(self_brief, "HISTORY_DIR", tmp_path / "empty")
    brief = self_brief.build_brief()
    # 全篇第一人称：是「我」在说话，不是别人在描述我
    assert "我在乎什么" in brief and "怕被看轻" in brief
    assert "我现在想要什么" in brief and "把直播撑下去" in brief
    assert "我能做什么" not in brief  # 没写就没有
    assert "你在乎什么" not in brief and "她在乎什么" not in brief
    # 文件自带的标题不该重复出现
    assert brief.count("我在乎什么") == 1


def test_missing_everything_is_empty(tmp_path, monkeypatch):
    monkeypatch.setattr(self_brief, "PERSONA_DIR", tmp_path / "none")
    monkeypatch.setattr(self_brief, "HISTORY_DIR", tmp_path / "none")
    assert self_brief.build_brief() == ""


def test_recent_said_from_history(tmp_path, monkeypatch):
    hist = tmp_path / "hist"
    hist.mkdir()
    (hist / "2026-12-03.md").write_text(
        "## 10:00:00 · 阿甲 · bilibili:1\n\n**阿甲**：\n\n你好\n\n**她**：\n\n在呢\n",
        encoding="utf-8")
    monkeypatch.setattr(self_brief, "PERSONA_DIR", tmp_path / "none")
    monkeypatch.setattr(self_brief, "HISTORY_DIR", hist)
    brief = self_brief.build_brief()
    # 优先取她自己说过的话，不是别人说的
    assert "我最近说过" in brief and "在呢" in brief
    assert "你好" not in brief


def test_brief_is_bounded(tmp_path, monkeypatch):
    big = "字" * 5000
    d = _write(tmp_path, "values.md", big)
    monkeypatch.setattr(self_brief, "PERSONA_DIR", d)
    monkeypatch.setattr(self_brief, "HISTORY_DIR", tmp_path / "none")
    assert len(self_brief.build_brief()) <= self_brief.MAX_CHARS
