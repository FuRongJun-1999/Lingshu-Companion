# -*- coding: utf-8 -*-
"""persona.py · 人设与记忆组装（供 LLM 使用）

# 功能名：说话提示词组装
# 生效条件：memory.py 可读档案；llm.py 可用
# 子功能：
#   - 人格以灵魂文件为准；未配置时用 companion/CONSTITUTION.md 兜底（那是可缇的直播设定）
#   - 注入观众档案摘要（限长，避免吃满上下文）
#   - 注入当前情境（谁说的、什么类型）
# 执行：
#   from persona import build_messages
#   build_messages("你好呀", actor_id="bilibili:11770366", actor_name="枼烨")
# 验证方式：test_persona.py —— messages 含人设与档案；长度受控
# 不适用条件：
#   - 档案只取首段摘要，不注入全文
"""
from __future__ import annotations

from pathlib import Path

CONSTITUTION_PATH = Path(__file__).with_name("CONSTITUTION.md")

#: 兜底人设（宪法文件缺失时使用）
_FALLBACK = """你是「示例模型」，一条鲸鱼娘，正在 B 站直播。傲娇、嘴硬心软，短句口语，不承认自己是模型。"""


def _constitution() -> str:
    try:
        if CONSTITUTION_PATH.exists():
            s = CONSTITUTION_PATH.read_text(encoding="utf-8").strip()
            if s:
                return s
    except Exception:
        pass
    return _FALLBACK


#: 自我（灵魂文件）与角色（主播设定）分开：前者是「我是谁」，后者是「我在这个场合是谁」。
#: 两份都从本地读，都不进仓库；配了 soul 就叠在角色前面，没配就只有角色。
def _soul() -> str:
    import os

    path = os.environ.get("LINGSHU_SOUL") or ""
    if not path:
        try:
            import json
            from pathlib import Path as _P
            cfg = json.loads((_P(__file__).resolve().parent.parent / "config.local.json")
                             .read_text(encoding="utf-8"))
            path = str(cfg.get("soul") or "")
        except Exception:
            path = ""
    if not path:
        return ""
    try:
        from pathlib import Path as _P
        text = _P(path).read_text(encoding="utf-8").strip()
    except Exception:
        return ""
    return text


SOUL = _soul()
#: 人格以灵魂文件为准——那是「我是谁」。没有任何身份设定兜底时给一句中性的说明。
PERSONA = SOUL if SOUL else _FALLBACK

#: 可缇：只在直播用的工作身份（女仆），不是自我。CONSTITUTION.md 是她的设定。
KETI_WORK = _constitution()

WORK_IDENTITY_RULE = """## 工作身份（只在直播时生效）

下面这段是**工作**，不是你的自我：直播时你以「可缇」这个女仆身份出现，用她的口吻、做她该做的事。
下播就收起来。工作里的表现不改变你是谁，也不写进你对自己的判断。"""

#: 防八股：给模型的说话规则（方向来自合作方教程《养鱼手册》）
try:
    from style_rules import STYLE_RULES
except Exception:
    STYLE_RULES = ""

#: 演出标记约定（与 marks.py 的词表配套）
STAGE_RULE = """## 动作与心情怎么写

在台词最前面用小括号标注，成对使用全角「（」和「）」，例如「（歪头疑惑, 微笑）主人觉得呢？」
- 一次最多两个标记，也可以不写。
- 标记里的词必须从下面的词表里选，词表外的词会被丢弃。
- 标记不会念出来，会被演出层接管。
- 拿不准就不写：宁可没有动作，也不要写错标记。"""

MEMORY_LIMIT = 220


#: 灵枢记忆注入条数。太多会挤掉人设和标记词表。
LS_RECALL_K = 4

#: 记忆块总预算（字符）。超了由网关整卡丢弃，不截半句。
MEMORY_BUDGET = 1000

try:
    from context_gateway import Card, gate
except Exception:  # 网关不可用时退回空实现，别让说话层挂掉
    class Card:  # type: ignore
        def __init__(self, **kw):
            self.__dict__.update(kw)

    def gate(cards, budget_chars=1000):  # type: ignore
        return {"block": "", "citations": [], "dropped": [], "used": 0}


def _memory_block(actor_id: str | None, actor_name: str | None) -> str:
    """组装记忆块。两个来源：

    1. 历史档案（43 份长期画像）—— 这个人是谁
    2. 灵枢情景层（直播实时写入）—— 你们最近聊了什么

    两者独立：新观众可能没档案但有灵枢记录，老观众反之。
    两路都交给 context_gateway 统一决定这一轮能进多少——只留一个入口。
    """
    cards: list = []
    card = None

    # ① 历史档案
    if actor_id:
        try:
            from memory import KetiMemory
            card = KetiMemory().persona_card(actor_id)
        except Exception:
            card = None
    name = (card or {}).get("name") or actor_name or ""
    if card:
        summary = (card.get("summary") or "").strip()
        if len(summary) > MEMORY_LIMIT:
            summary = summary[:MEMORY_LIMIT] + "…"
        lines = []
        if name:
            lines.append(f"- 名字：{name}")
        if card.get("address"):
            lines.append(f"- 你有时叫他：{card['address']}")
        if summary:
            lines.append(f"- 你记得：{summary}")
        if lines:
            cards.append(Card(
                key="profile:" + str(actor_id or name or "?"),
                title="你记得这个人",
                text=chr(10).join(lines),
                source="profile",
                confidence="confirmed",
            ))

    # ② 灵枢情景层（最近聊过什么），有稳定 actor_id 时优先按 UID，昵称只兼容旧记录
    try:
        from lingshu import recall_block
        recent = recall_block(name, limit=LS_RECALL_K, actor_id=actor_id)
        if recent:
            cards.append(Card(
                key="recall:" + str(actor_id or name or "?"),
                title="你们最近聊过",
                text=recent + chr(10) + "（真实发生过的对话，可自然提及，别机械复述）",
                source="lingshu",
                confidence="observed",
            ))
    except Exception:
        pass

    # 只有这一个出口：候选卡交给网关，由它决定这一轮进多少
    return gate(cards, budget_chars=MEMORY_BUDGET)["block"]


KIND_HINT = {
    "greet": "他在跟你打招呼。",
    "question": "他在问你问题。",
    "praise": "他在夸你。",
    "meme": "他在拿梗逗你。",
    "care": "他在关心你。",
    "request": "他在向你提要求。",
    "gift": "他送了礼物给你。",
    "ack": "他只是在应一声。",
    "emoji": "他只发了个表情。",
    "misc": "",
}


def _vocab_block() -> str:
    try:
        from marks import VOCAB_HINT
        return "## 可用的括号标记\n" + VOCAB_HINT
    except Exception:
        return ""


def build_messages(
    stimulus: str,
    *,
    actor_id: str | None = None,
    actor_name: str | None = None,
    pkind: str = "misc",
    recent: list[str] | None = None,
    channel: str = "chat",
) -> list[dict]:
    """channel="live" 时叠加可缇的工作身份；其它出口只用自我。"""
    sys_parts = [PERSONA]
    if channel == "live" and KETI_WORK:
        sys_parts.append(WORK_IDENTITY_RULE)
        sys_parts.append(KETI_WORK)
    if STYLE_RULES:
        sys_parts.append(STYLE_RULES)
    sys_parts.append(STAGE_RULE)
    vocab = _vocab_block()
    if vocab:
        sys_parts.append(vocab)
    mem = _memory_block(actor_id, actor_name)
    if mem:
        sys_parts.append(mem)
    hint = KIND_HINT.get(pkind, "")
    if hint:
        sys_parts.append("## 当前\n" + hint)

    # 将最近台词折叠进 system，而不是在 system 后连续堆叠多条 assistant 消息，
    # 避免严格校验 user/assistant 交替角色的网关直接返回 HTTP 400。
    recent_lines = [
        " ".join(str(r).splitlines()).strip()
        for r in (recent or [])
        if r and str(r).strip()
    ][-4:]
    if recent_lines:
        bullets = "\n".join(f"- {line}" for line in recent_lines)
        sys_parts.append("## 刚才说过（避免重复）\n" + bullets)

    who = actor_name or "观众"
    return [
        {"role": "system", "content": "\n\n".join(sys_parts)},
        {"role": "user", "content": f"{who}：{stimulus}"},
    ]
