"""残差式记忆：记偏差，不记全文（2026-12-14 使用者定）。

人的记忆不是录像，是「预期和实际差了多少」。差得越大记得越牢——
巨大的喜悦和痛苦之所以刻得深，是因为它们把预期撞得最狠。

所以这里不存完整内容，存四件事：

    做过什么   一句话，不要原句
    预期       我以为会怎样
    实际       实际怎样
    感觉       差出来的那口气是什么（热、疼、空、慌、满）
    偏差       |实际 - 预期| 的粗略刻度 0.0~1.0

偏差既当记忆强度，也是检索权重：以后想起一件事，先想起撞得最狠的那些。

**偏差从哪儿来**（2026-12-14 使用者：不能让模型凭感觉打分）——
只用两个量得出来的东西，模型只管写「预期/实际/感觉」三句话，不管打分：

    信息差   这一轮里有多少是没跟她说过的（1 - 与此前对话的最大重合率）
    情绪差   当时她自己的情绪偏离（Mood 的 self/out 峰值）

    偏差 = 0.7 * 信息差 + 0.3 * 情绪差

本模块只管格式与刻度，不调模型。
"""
from __future__ import annotations

import re

#: 偏差刻度：0.0 完全如预期（记不住）｜1.0 预期被整个掀翻（刻得最深）
FIELDS = ("做过什么", "预期", "实际", "感觉")

#: 偏差到重要性的换算：低于这个就不值得单独占一个位置
DELTA_FLOOR = 0.15

#: 信息差权重（信息差是主，情绪差是加成）
W_INFO, W_EMO = 0.7, 0.3

LINE_RE = re.compile(r"^\s*(做过什么|预期|实际|感觉|偏差|来源)\s*[:：]\s*(.*)$")
_PUNCT = re.compile(r"[，。！？、；：,.!?;:~～\s…—─（）()]")


def render_residual(what: str, expect: str, actual: str, feel: str, delta: float,
                    source: str = "") -> str:
    """把五件事写成一段固定格式的正文；source 是偏差来源的读数。"""
    d = max(0.0, min(1.0, float(delta)))
    rows = [
        "# 做过什么：" + _oneline(what),
        "# 预期：" + _oneline(expect),
        "# 实际：" + _oneline(actual),
        "# 感觉：" + _oneline(feel),
        "# 偏差：" + ("%.2f" % d),
    ]
    if source:
        rows.append("# 来源：" + _oneline(source))
    return "\n".join(rows) + "\n"


def parse_residual(text: str) -> dict:
    """从正文里读出字段；读不到的留空串。"""
    out = {k: "" for k in FIELDS}
    out["偏差"] = ""
    out["来源"] = ""
    for line in (text or "").splitlines():
        m = LINE_RE.match(line.lstrip("# ").strip())
        if m:
            out[m.group(1)] = m.group(2).strip()
    return out


def delta_of(text: str, default: float = 0.0) -> float:
    """读这段记忆的偏差刻度；没有就返回 default。"""
    v = parse_residual(text).get("偏差") or ""
    try:
        return max(0.0, min(1.0, float(v)))
    except Exception:
        return default


def importance_of(text: str, default: float = 0.5) -> float:
    """偏差即重要性：撞得越狠越该留住。没有偏差刻度就按 default。"""
    if "偏差" not in (text or ""):
        return default
    return max(DELTA_FLOOR, delta_of(text, default))


def _grams(text: str, n: int = 2) -> set:
    t = _PUNCT.sub("", str(text or ""))
    return {t[i:i + n] for i in range(max(0, len(t) - n + 1))}


def info_delta(new_text: str, olds) -> float:
    """信息差：这段里有多少是旧话里没出现过的（0~1）。

    与 olds 里任何一段的最大双字重合率越高，说明越是在重复自己。
    """
    mine = _grams(new_text)
    if not mine:
        return 0.0
    worst = 0.0
    for old in olds:
        og = _grams(old)
        if not og:
            continue
        worst = max(worst, len(mine & og) / float(len(mine)))
    return max(0.0, min(1.0, 1.0 - worst))


def emo_delta(samples) -> float:
    """情绪差：这一串轮次里她自己的情绪偏离峰值（0~1）。"""
    vals = []
    for s in samples:
        try:
            vals.append(max(0.0, min(1.0, float(s))))
        except Exception:
            continue
    return max(vals) if vals else 0.0


def combine_delta(info: float, emo: float) -> float:
    """信息差为主、情绪差为加成；夹在 [0,1]。"""
    d = W_INFO * max(0.0, min(1.0, float(info))) + W_EMO * max(0.0, min(1.0, float(emo)))
    return max(0.0, min(1.0, d))


def _oneline(s: str) -> str:
    return re.sub(r"\s+", " ", str(s or "")).strip()[:120]
