# -*- coding: utf-8 -*-
"""qq_body.py · 把 QQ 回复映射到桌面形象

# 功能名：QQ → 桌宠表情/姿态/口型
# 生效条件：bridge 8789 可写；config/qq.local.json 的 body.enabled 不为 false
# 子功能：
#   - 每条回复先给一个「看向镜头」姿态
#   - 按关键词挑一个表情，且只在 config/body-mapping.json 里存在的表情名中挑，避免模型没有的表情
#   - 私聊可选 TTS 出声（带口型）；群聊默认只动表情，避免刷屏
# 执行：qq_bridge 每次 send_private/send_group 后在后台线程调用 react(text, kind)
# 验证方式：test_qq_body.py（离线，注入假 _post/_speak）
# 不适用条件：
#   - bridge 不可达时只回文字，动作静默失败（不抛）
#   - 表情名依赖当前模型；换模型要改 config/body-mapping.json
"""
from __future__ import annotations

import json
import urllib.request
from pathlib import Path

_REPO = Path(__file__).resolve().parent.parent
_MAPPING = _REPO / "config" / "body-mapping.json"

#: 关键词 → 候选表情名；候选必须出现在 body-mapping.json 的 emotion 值里才会用
_MOODS = (
    (("喜欢", "爱你", "心动", "亲亲"), "爱心眼"),
    (("生气", "讨厌", "哼"), "黑脸"),
    (("难过", "委屈", "想哭", "呜呜"), "流泪"),
    (("害怕", "紧张", "吓"), "流冷汗"),
    (("困", "睡", "晚安"), "＞＜"),
    (("为什么", "疑问", "不知道", "？"), "圈圈眼"),
    (("开心", "笑", "好呀", "哈哈", "来了"), "＞＜"),
)


def valid_expressions() -> set:
    """当前模型可用的表情名（取自 body-mapping.json 的 emotion 值）。"""
    try:
        data = json.loads(_MAPPING.read_text(encoding="utf-8"))
    except Exception:
        return set()
    out = set()
    for value in (data.get("emotion") or {}).values():
        if isinstance(value, str) and value.strip():
            out.add(value.strip())
    return out


class QQBody:
    """把文字回复变成桌面形象的动作。线程安全地做短超时 HTTP，不拖住调用方。"""

    def __init__(self, *, bridge: str = "http://127.0.0.1:8789",
                 speak_private: bool = True, speak_group: bool = False,
                 tts_url: str | None = None, timeout: float = 2.0):
        self.bridge = bridge.rstrip("/")
        self.speak_private = bool(speak_private)
        self.speak_group = bool(speak_group)
        self.tts_url = tts_url
        self.timeout = float(timeout)
        self._expressions = valid_expressions()

    # ── 对外 ──
    def describe(self) -> str:
        return (self.bridge
                + " 私聊" + ("出声" if self.speak_private else "静音")
                + " 群聊" + ("出声" if self.speak_group else "静音")
                + " 表情 " + str(len(self._expressions)) + " 个")

    def react(self, text: str, kind: str = "private") -> bool:
        text = (text or "").strip()
        if not text:
            return False
        ok = self._post("/pose", {"params": {"ParamEyeBallX": 0.0, "ParamEyeBallY": 0.0},
                                  "ms": 1600})
        name = self.expression_for(text)
        if name:
            ok = self._post("/set", {"name": name}) or ok
        if self.should_speak(kind):
            self._speak(text)
        return ok

    # ── 内部 ──
    def expression_for(self, text: str) -> str:
        if not self._expressions:
            return ""
        for words, name in _MOODS:
            if name in self._expressions and any(w in text for w in words):
                return name
        return ""

    def should_speak(self, kind: str) -> bool:
        return self.speak_private if kind == "private" else self.speak_group

    def _post(self, path: str, payload: dict) -> bool:
        try:
            req = urllib.request.Request(
                self.bridge + path,
                data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                headers={"content-type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                return 200 <= resp.status < 300
        except Exception:
            return False

    def _speak(self, text: str) -> bool:
        """本地 TTS 出声（同时推口型）。失败静默——QQ 那边文字已经发出去了。"""
        try:
            import body as body_mod
        except Exception:
            return False
        try:
            voice = body_mod.Body(tts_url=self.tts_url or body_mod.DEFAULT_TTS)
            voice.speak(text)
            return True
        except Exception:
            return False
