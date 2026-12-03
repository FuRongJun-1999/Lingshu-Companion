# -*- coding: utf-8 -*-
"""记忆库选择：config.local.json 的 memoryRoot 优先于机器级 MDCG_ROOT。"""
from __future__ import annotations

import json

import lingshu


def test_configured_root_reads_file(tmp_path):
    cfg = tmp_path / "config.local.json"
    cfg.write_text(json.dumps({"memoryRoot": str(tmp_path / "brain")}), encoding="utf-8")
    assert lingshu._configured_root(cfg) == str(tmp_path / "brain")


def test_configured_root_missing_is_empty(tmp_path):
    assert lingshu._configured_root(tmp_path / "nope.json") == ""


def test_data_root_prefers_configured(tmp_path, monkeypatch):
    brain = tmp_path / "brain"
    brain.mkdir()
    monkeypatch.setattr(lingshu, "_configured_root", lambda *a, **kw: str(brain))
    monkeypatch.setenv("MDCG_ROOT", str(tmp_path / "other"))
    assert str(lingshu._data_root()) == str(brain)
