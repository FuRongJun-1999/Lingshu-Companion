"""残差式记忆：记偏差，不记全文（2026-12-14 使用者定）。

人的记忆不是录像，是「预期和实际差了多少」。差得越大记得越牢——
巨大的喜悦和痛苦之所以刻得深，是因为它们把预期撞得最狠。

所以这里不存完整内容，存四件事：

    做过什么   一句话，不要原句
    预期       我以为会怎样
    实际       实际怎样
    感觉       差出来的那口气是什么（热、疼、空、慌、满）
    偏差       |实际 - 预期| 的粗略刻度 0.0~1.0

偏差既当记忆强度，也当检索权重：以后想起一件事，先想起撞得最狠的那些。

本模块只管格式与刻度，不调模型。
"""
from __future__ import annotations

import re

#: 偏差刻度：0.0 完全如预期（记不住）｜1.0 预期被整个掀翻（刻得最深）
FIELDS = ("做过什么", "预期", "实际", "感觉")

#: 偏差到重要性的换算：低于这个就不值得单独占一个位置
DELTA_FLOOR = 0.15

LINE_RE = re.compile(r"^\s*(做过什么|预期|实际|感觉|偏差)\s*[:：]\s*(.*)$")


def render_residual(what: str, expect: str, actual: str, feel: str, delta: float) -> str:
    """把五件事写成一段固定格式的正文。"""
    d = max(0.0, min(1.0, float(delta)))
    rows = [
        "# 做过什么：" + _oneline(what),
        "# 预期：" + _oneline(expect),
        "# 实际：" + _oneline(actual),
        "# 感觉：" + _oneline(feel),
        "# 偏差：" + ("%.2f" % d),
    ]
    return "\n".join(rows) + "\n"


def parse_residual(text: str) -> dict:
    """从正文里读出五个字段；读不到的留空串。"""
    out = {k: "" for k in FIELDS}
    out["偏差"] = ""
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


def _oneline(s: str) -> str:
    return re.sub(r"\s+", " ", str(s or "")).strip()[:120]
