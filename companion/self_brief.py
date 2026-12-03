# -*- coding: utf-8 -*-
"""self_brief.py · 把「我是谁」拆成五块喂给说话层

# 功能名：五要素自我简报（认知/价值/想要/能做/做过）
# 生效条件：persona.build_messages 拼系统提示时；config/persona/ 下有对应文件，或有交互记录
# 子功能：
#   - 自我认知：来自 CONSTITUTION.md（已由 persona 注入），这里不重复
#   - 价值观：config/persona/values.md
#   - 想要什么：config/persona/goals.md
#   - 能做什么：config/persona/can_do.md（只写已实现的，不写选项表）
#   - 做过什么：data/interactions 最近若干条（运行时数据，不进仓库）
# 执行：build_brief() → 拼进系统提示
# 验证方式：test_self_brief.py —— 有文件就出块、缺文件就跳过、总量受控、第一人称
# 不适用条件：
#   - 文件缺失时静默跳过，不编造；没写过就是没写过
#   - 只读本机文件，不联网、不查认知图（进程可能没有 cg 权限）
"""
from __future__ import annotations

import re
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
PERSONA_DIR = REPO / "config" / "persona"
HISTORY_DIR = REPO / "data" / "interactions"

MAX_CHARS = 1200
HISTORY_LIMIT = 4

#: 全部用第一人称：这份简报是「我」在说话，不是别人在描述我。
SECTIONS = (
    ("values.md", "## 我在乎什么"),
    ("goals.md", "## 我现在想要什么"),
    ("can_do.md", "## 我能做什么"),
)

#: 记录格式：**名字**：\n\n正文
_SPEAKER_RE = re.compile(r"^\*\*(.+?)\*\*\s*[：:]\s*(.*)$")


def _read(path: Path, limit: int = 600) -> str:
    """读一节正文；文件自带的标题行丢掉，避免和简报小标题重复。"""
    try:
        text = path.read_text(encoding="utf-8").strip()
    except (OSError, UnicodeDecodeError):
        return ""
    lines = text.splitlines()
    while lines and (not lines[0].strip() or lines[0].lstrip().startswith("#")):
        lines.pop(0)
    body = "\n".join(lines).strip()
    return body[:limit]


def recent_said(limit: int = HISTORY_LIMIT) -> list[str]:
    """最近几条她说过的话；没有她的就取最近几条对话。"""
    try:
        files = sorted(HISTORY_DIR.glob("*.md"))
    except OSError:
        return []
    if not files:
        return []
    try:
        lines = files[-1].read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return []
    entries: list[tuple[str, str]] = []
    speaker = None
    for raw in lines:
        text = raw.strip()
        if not text:
            continue
        match = _SPEAKER_RE.match(text)
        if match:
            speaker = match.group(1).strip()
            inline = match.group(2).strip()
            if inline:
                entries.append((speaker, inline))
                speaker = None
            continue
        if speaker:
            entries.append((speaker, text))
            speaker = None
    hers = [body for who, body in entries if who.startswith("她")]
    picked = hers or [body for _who, body in entries]
    return picked[-limit:]


def build_brief(max_chars: int = MAX_CHARS) -> str:
    parts: list[str] = []
    for filename, title in SECTIONS:
        body = _read(PERSONA_DIR / filename)
        if body:
            parts.append(title + "\n" + body)
    said = recent_said()
    if said:
        parts.append("## 我最近说过\n" + "\n".join("- " + s for s in said))
    text = "\n\n".join(parts).strip()
    return text[:max_chars] if text else ""
