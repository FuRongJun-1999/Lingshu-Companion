# -*- coding: utf-8 -*-
"""确保对 LLM 公布的每个标记都有真实映射。"""
import re

from marks import EMOTION_MAP, MOTION_WORDS, POSE_MAP, VOCAB_HINT, split_by_kind


def test_every_advertised_vocab_mark_maps_to_an_output():
    words = re.findall(r"「([^」]+)」", VOCAB_HINT.split("（一次", 1)[0])
    assert words
    for word in words:
        mapped = split_by_kind([word])
        assert mapped["expr"] or mapped["pose"] or mapped["motion"], f"未映射词表项：{word}"


def test_vocab_does_not_advertise_removed_head_angle_actions():
    for word in ("歪头", "歪头疑惑", "点头", "摇头", "抬头挺胸", "垂头丧气"):
        advertised = VOCAB_HINT.split("（一次", 1)[0]
        assert word not in advertised
        assert word not in POSE_MAP
