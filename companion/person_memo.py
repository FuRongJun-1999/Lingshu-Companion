"""人物卡的三层折叠（2026-12-13 使用者定）。

分三层，各自更新速度不同，上层把下层折进去后就清空下层：

    刚刚   每 10 条一批写一条，只留最近 10 条（临时）
    今日   每晚 24:00 把「刚刚」折成一条（在「本周」里是临时的）
    本周   每天把上一天的「今日」折进「本周」，滚动 7 天（长期）

稳定状态：本周 1 条 + 今日 1 条 + 刚刚 ≤10 条，纸面不再无限变厚。

本模块只管纸面（正文三段怎么切、怎么渲染），不调模型、不碰库。
折叠用的模型调用在调用方（qq_bridge）里做。
"""
from __future__ import annotations

#: 短期印象保留条数：与群批次 GROUP_WINDOW 一致（使用者 2026-12-13：预算对齐）
SHORT_KEEP = 10

#: 段名，顺序即渲染顺序
SEC_SHORT = "刚刚"
SEC_DAY = "今日"
SEC_WEEK = "本周"
SEC_ORDER = (SEC_SHORT, SEC_DAY, SEC_WEEK)

#: 稳定状态里每日折一次、每周滚动 7 天
WEEK_DAYS = 7


def split_body(text: str):
    """正文切成 (头部行, {段名: [行]})。

    头部 = 第一个「## 」之前的所有行（六要素、信任这些不参与折叠）。
    没有段时返回空字典。
    """
    head, sec = [], {}
    cur = None
    for line in (text or "").splitlines():
        if line.startswith("## "):
            name = line[3:].strip()
            # 「## 刚刚（最近 10 条）」这种带注的，取括号前
            name = name.split("（")[0].split("(")[0].strip()
            cur = name if name in SEC_ORDER else "_other"
            sec.setdefault(cur, [])
            continue
        if cur is None:
            head.append(line)
        else:
            sec.setdefault(cur, []).append(line)
    # 迁移（2026-12-13）：旧版是一路追加的「- 【聚合 ...】」行，没有段。
    # 第一次改写时把它们收进「今日」，交给下一次折叠并进「本周」。
    legacy = [h for h in head if h.strip().startswith("- 【聚合")]
    if legacy:
        head = [h for h in head if h not in legacy]
        sec.setdefault(SEC_DAY, []).extend(legacy)
    return head, sec


def render_body(head, sec) -> str:
    """把 (头部, 段) 渲染回正文。只渲染三个正式段，_other 原样保留。"""
    out = list(head)
    while out and not out[-1].strip():
        out.pop()
    for name in SEC_ORDER:
        rows = [r for r in sec.get(name, []) if r.strip()]
        if not rows:
            continue
        out.append("")
        # 段名写清它是草稿还是留档（2026-12-13 使用者：垃圾话不该存，
        # 只有周印象里能核对的原话才算存下来的东西）
        title = {"刚刚": "刚刚（草稿 · 最近 " + str(SHORT_KEEP) + " 条 · 折完就清）",
                 "今日": "今日（草稿 · 进周印象后清）",
                 "本周": "本周（留档 · 滚动 " + str(WEEK_DAYS) + " 天 · 原话可核对）"}[name]
        out.append("## " + title)
        out.extend(rows)
    other = [r for r in sec.get("_other", []) if r.strip()]
    if other:
        out.append("")
        out.extend(other)
    return "\n".join(out).rstrip() + "\n"


def append_short(text: str, line: str):
    """往「刚刚」加一条，超出的从最老的丢。返回 (新正文, 丢掉的条数)。"""
    head, sec = split_body(text)
    rows = [r for r in sec.get(SEC_SHORT, []) if r.strip()]
    rows.append(line)
    dropped = 0
    while len(rows) > SHORT_KEEP:
        rows.pop(0)
        dropped += 1
    sec[SEC_SHORT] = rows
    return render_body(head, sec), dropped


def take_short(text: str):
    """取出「刚刚」那几条（折叠用），并返回清空后的正文。"""
    head, sec = split_body(text)
    rows = [r for r in sec.get(SEC_SHORT, []) if r.strip()]
    sec[SEC_SHORT] = []
    return rows, render_body(head, sec)


def write_sections(text: str, day_line=None, week_line=None, clear_short=False):
    """按折叠结果写回：今日/本周 换新，可选清空刚刚。"""
    head, sec = split_body(text)
    if clear_short:
        sec[SEC_SHORT] = []
    if day_line is not None:
        sec[SEC_DAY] = [day_line]
    if week_line is not None:
        sec[SEC_WEEK] = [week_line]
    return render_body(head, sec)


def short_rows(text: str):
    return [r for r in split_body(text)[1].get(SEC_SHORT, []) if r.strip()]


def day_rows(text: str):
    return [r for r in split_body(text)[1].get(SEC_DAY, []) if r.strip()]


def week_rows(text: str):
    return [r for r in split_body(text)[1].get(SEC_WEEK, []) if r.strip()]


def strip_prefix(line: str) -> str:
    """把「- 【12-13 12:39】」这种前缀去掉，只留内容，喂给折叠模型。"""
    s = (line or "").strip()
    if s.startswith("- "):
        s = s[2:]
    i = s.find("】")
    if s.startswith("【") and i > 0:
        s = s[i + 1:].strip()
    return s


def write_all(text: str, day: list, week: list, keep_short: bool = False) -> str:
    """按折叠结果整段写回：今日/本周 用给定内容替换（空列表＝清空）。"""
    head, sec = split_body(text)
    if not keep_short:
        sec[SEC_SHORT] = []
    sec[SEC_DAY] = [r for r in (day or []) if r.strip()]
    sec[SEC_WEEK] = [r for r in (week or []) if r.strip()]
    return render_body(head, sec)
