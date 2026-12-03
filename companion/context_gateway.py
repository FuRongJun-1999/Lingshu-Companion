# -*- coding: utf-8 -*-
"""context_gateway.py · 记忆网关：这一轮给模型看什么，只由一个入口决定

# 功能名：记忆网关（单一入口 + 预算 + 来源与状态）
# 生效条件：persona._memory_block 组装记忆时
# 子功能：
#   - 收候选卡（档案 / 认知图召回 / 其它来源），每张带 source、confidence、status
#   - 过滤：sealed / quarantined 不参与；空卡丢弃；重复文本去重
#   - 排序：priority → 来源权重 → 可信度
#   - 预算：超过字符上限就整卡丢弃，不做半截截断
#   - 输出：一段 memory_block + 引用清单（谁被用了、谁被丢了及原因）
# 执行：gate(cards, budget_chars=...)
# 验证方式：test_context_gateway.py —— 状态过滤/去重/预算/排序/引用
# 不适用条件：
#   - 只做选择与裁剪，不做检索（检索仍在各来源里）
#   - 没有相关度打分：我们不查向量库，用优先级与来源权重排序
#
# 结构思路参考合作方《AI 大脑：图书馆计划》（YDNh22844/ai-brain-library，
# 大肥鱼开源许可 1.0，版权 缘定奈何 / Y.D.Nh）的「一个入口」与「证据优先」两条；
# 代码为独立实现，未复制其文件。
"""
from __future__ import annotations

from dataclasses import dataclass

STATUS_OK = ("active", "stale")
CONFIDENCE_WEIGHT = {"confirmed": 1.0, "observed": 0.8, "inferred": 0.5, "unconfirmed": 0.2}
SOURCE_WEIGHT = {"profile": 3, "lingshu": 2, "brief": 1, "recent": 1}


@dataclass
class Card:
    key: str
    title: str
    text: str
    source: str
    confidence: str = "observed"
    status: str = "active"
    priority: int = 0

    def section(self) -> str:
        return "## " + self.title + "\n" + self.text


def gate(cards, budget_chars: int = 1000) -> dict:
    """返回 {block, citations, dropped, used}；调用方只把 block 拼进系统提示。"""
    kept: list[Card] = []
    dropped: list[tuple[str, str]] = []
    seen: set[str] = set()

    for card in cards or []:
        text = (card.text or "").strip()
        if card.status not in STATUS_OK:
            dropped.append((card.key, "status:" + card.status))
            continue
        if not text:
            dropped.append((card.key, "empty"))
            continue
        fingerprint = text[:120]
        if fingerprint in seen:
            dropped.append((card.key, "duplicate"))
            continue
        seen.add(fingerprint)
        kept.append(card)

    kept.sort(
        key=lambda c: (
            c.priority,
            SOURCE_WEIGHT.get(c.source, 1),
            CONFIDENCE_WEIGHT.get(c.confidence, 0.2),
        ),
        reverse=True,
    )

    sections: list[str] = []
    citations: list[dict] = []
    used = 0
    for card in kept:
        section = card.section()
        cost = len(section) + 2
        if used + cost > budget_chars:
            dropped.append((card.key, "budget"))
            continue
        used += cost
        sections.append(section)
        citations.append({"key": card.key, "source": card.source,
                          "confidence": card.confidence, "status": card.status})

    return {"block": "\n\n".join(sections), "citations": citations,
            "dropped": dropped, "used": used}
