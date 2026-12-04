# -*- coding: utf-8 -*-
"""回复前自动翻旧账：把「他当时怎么说、她怎么答」的原话捞回来。

使用者 2026-12-04 定的口径：
  「她说话之前完全没找记忆相关内容，这就是问题。改成代码自动触发，
   在她回复之前就自动调用灵枢去找到相关记忆原文。注入也就 2000token 上限。
   复用灵枢的人物树、日桶这些机制。」

所以这里不发明机制，直接复用引擎的桶作用域召回（bucketscope.scope_recall：
会话桶优先 → 日桶倒排），只做三件引擎不做的事：
  ① 只留**对话原文**（qq_priv_ / qq_group_ 节点里的「他说…她答…」），
     人物卡、摘要、自我状态这些是背景，术语不同、学不到口气；
  ② 按 token 预算截断（默认 2000）。超了先丢早的，不丢近的；
  ③ 拼成能直接塞进 system 的段落。取不到就给空串，调用方省掉这段。
"""
import re
import time

#: 默认 token 上限（使用者给的数）
BUDGET_TOKENS = 2000
#: 一条最多进多少字，防单条挤爆预算
MAX_ITEM_CHARS = 220
#: 粗算：中文 1 字约 0.7 token，故字符预算 = token / 0.7
CHARS_PER_TOKEN = 0.7

#: 只要这两种节点的原文——它们是对话本身
DIALOG_PREFIX = ("qq_priv_", "qq_group_")
#: 「他说「…」，她答「…」」的抽取（写入时就是这个格式）
PAIR = re.compile(r"他说「(.+?)」，她答「(.+?)」", re.S)
#: 长文不存正文，节点只留说明和路径——单独认，别跟对话混
WORK = re.compile(r"# 子功能：他说「(.+?)」，她写了 (\d+) 字，开头是「(.+?)」", re.S)
WORK_PATH = re.compile(r"# 执行：正文在 (.+?)（")
#: 长文行的标记（拼装时据此换句式）
WORK_TAG = "\x00"


def _pairs(node):
    body = str(node.get("content") or "")
    for him, her in PAIR.findall(body):
        him = re.sub(r"\s+", " ", him).strip()
        her = re.sub(r"\s+", " ", her).strip()
        if him and her:
            yield him, her


def recall(cg, session, query, budget_tokens=BUDGET_TOKENS):
    """返回 (段落, 统计)。任何异常都吞在这里——翻旧账失败不该挡住回复。"""
    stat = {"cand": 0, "kept": 0, "chars": 0, "err": ""}
    if cg is None or not (query or "").strip():
        return "", stat
    try:
        from md_cg import bucketscope as _bs      # noqa: PLC0415
        picks = _bs.scope_recall(cg, query, session, time.time(), cap=12)
    except Exception as e:                        # noqa: BLE001
        stat["err"] = type(e).__name__ + ": " + str(e)[:80]
        return "", stat

    rows = []
    for node, _score, _qual, _prov in picks:
        nid = str(node.get("id") or "")
        if not nid.startswith(DIALOG_PREFIX):
            continue
        stat["cand"] += 1
        mw = WORK.search(str(node.get("content") or ""))
        if mw:
            him, n, head = mw.group(1), mw.group(2), mw.group(3)
            mp = WORK_PATH.search(str(node.get("content") or ""))
            # 长文单独成句，不套「你答」壳——三层引号读着别扭
            rows.append((him[:MAX_ITEM_CHARS],
                         WORK_TAG + "他请你写「" + him + "」，你写了 " + n + " 字，开头「" + head + "」" +
                         ("，正文在 " + mp.group(1) if mp else "")))
            continue
        for him, her in _pairs(node):
            rows.append((him[:MAX_ITEM_CHARS], her[:MAX_ITEM_CHARS]))

    if not rows:
        return "", stat

    # 预算从最后一条往前算：近的优先留下，超预算的早句才丢
    limit = int(budget_tokens / CHARS_PER_TOKEN)
    kept, used = [], 0
    for him, her in reversed(rows):
        cost = len(him) + len(her) + 4
        if used + cost > limit and kept:
            break
        kept.append((him, her))
        used += cost
    kept.reverse()
    stat["kept"] = len(kept)
    stat["chars"] = used

    lines = ["## 你以前碰上类似的，是这么说的（原句，照这个口气）"]
    for him, her in kept:
        if her.startswith(WORK_TAG):
            # 长文的 him 已经是「他请你写」的内容，别再套一层「他说」
            lines.append("- " + her[len(WORK_TAG):] + "。要原文就照那个路径去读，读不读由你判断")
        else:
            lines.append("- 他说「" + him + "」，你答「" + her + "」")
    lines.append("以上都是真发生过的原话。口气、长短都照它来，别另起一套说法。")
    return chr(10).join(lines), stat
