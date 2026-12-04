# -*- coding: utf-8 -*-
"""正负记忆：他说好的记正的，说错的记负的，遇到过就告警或拦截。

为什么分两档（这是这模块的核心判断，不是随手加的）：

· 用词/事实错 —— 客观可判（「我认」该是「说得对」）。这类**直接改写或硬拦**，
  不会误伤，因为换个语境也还是错的。
· 判断错 —— 主观、依赖语境（把推断当结论说出去）。这类**只软提醒**，
  硬拦会把她卡得不敢下判断，而她本来就容易停在「能证明不是 A」。

升级规则：第一次只记，第二次同一条才升级成硬拦。错一次就永久拦，
攒久了会互相打架，也把她绑死。

作废：judgement 类可以 expired 掉（判据改了）。用 forget 留痕，不硬删。

正记忆存的是**哪句好、为什么好**，不是「他夸我了」——只记表扬密度，
她会往讨好滑；具体到句子才学得会。
"""
from __future__ import annotations

import re
import time

KIND_WORD = "word"      # 用词/事实：可硬拦、可改写
KIND_JUDGE = "judge"    # 判断：只软提醒

#: 条件维度：只在哪种场合算数。没记就是处处适用。
#: 为什么要有：同一句在不同场合未必都错，无条件地拦就是误伤（这是外部评审点出来的）。
SCOPE_ANY = "any"
SCOPES = (SCOPE_ANY, "group", "private")

#: 负记忆节点的 id 前缀，靠它和别的 rejected 条目分开
NEG_PREFIX = "qq_neg_"
#: 命中即视为「同一条」的相似门槛
SAME = 0.72

#: 库根，set_root 时给
ROOT = None


def set_root(path):
    global ROOT
    ROOT = path


def _nid(kind: str, key: str) -> str:
    h = 0
    for ch in key:
        h = (h * 131 + ord(ch)) % 1000000007
    return NEG_PREFIX + kind + "_" + str(h)


def _scope_hit(want: str, now: str) -> bool:
    """这条错在当前场合算不算数。"""
    return want in ("", SCOPE_ANY) or not now or want == now


def record_negative(cg, bad: str, good: str, kind: str = KIND_WORD,
                    why: str = "", scope: str = SCOPE_ANY) -> dict:
    """记一条负记忆。bad 是她说错的样子，good 是该怎么写（判断类可空）。

    scope 限定这条只在群聊/私聊算数；缺省处处适用。
    """
    bad = (bad or "").strip()
    if not bad:
        return {"ok": False, "error": "空的"}
    nid = _nid(kind, bad)
    prev = cg.get(nid)
    if prev:
        # 第二次：升级成硬拦。tags 不能从 get() 取（取回来是空的），按原样重建。
        cg.add(nid, str(prev.get("content") or ""), layer="rejected",
               tags=["qq", "负记忆", kind, "hard"], verification_basis="other",
               rejection_reason=why or "他说不对", importance=0.0,
               condition_space={"scope": scope}, override=True)
        return {"ok": True, "node_id": nid, "escalated": True}
    content = ("# 假设：" + bad + "\n"
               "# 否决原因：" + (why or "他说不对") + "\n"
               "# 该改成：" + (good or "（没有固定写法，按语境来）") + "\n"
               "# 验证：" + ("口述" if kind == KIND_JUDGE else "改写") + "\n"
               + ("# 场合：" + scope + "\n" if scope != SCOPE_ANY else ""))
    cg.add_rejected(bad, why or ("他说不对，该改成 " + good if good else "他说不对"),
                    verification_basis="other", tags=["qq", "负记忆", kind])
    cg.add(nid, content, layer="rejected", tags=["qq", "负记忆", kind],
           verification_basis="other", rejection_reason=why or "他说不对",
           importance=0.0, condition_space={"scope": scope}, override=True)
    return {"ok": True, "node_id": nid, "escalated": False}


def record_positive(cg, good: str, why: str = "") -> dict:
    """记一条正记忆：哪句好、为什么好。"""
    good = (good or "").strip()
    if not good:
        return {"ok": False, "error": "空的"}
    nid = "qq_pos_" + str(int(time.time()))
    content = ("# 功能名：他说这句好\n"
               "# 生效条件：群里/私聊说话\n"
               "# 子功能：好句「" + good + "」\n"
               "# 执行：照着这个味道说，别原样抄\n"
               "# 验证方式：他当场认的\n"
               "# 不适用条件：场景不同就别硬套\n")
    cg.add(nid, content, layer="knowledge", tags=["qq", "正记忆"], importance=0.6)
    return {"ok": True, "node_id": nid}


def check(cg, text: str, scope: str = "") -> tuple:
    """她说的话有没有踩到负记忆。返回 (verdict, [命中])。

    verdict:
      "rewrite" — 用词类且已升级过硬拦，直接换掉
      "block"   — 用词类但只犯过一次，打回重说
      "warn"    — 判断类，不拦，只回一句提醒
      ""        — 干净
    """
    t = (text or "").strip()
    if not t or cg is None:
        return "", []
    hits = []
    files = list((ROOT / "rejected").glob(NEG_PREFIX + "*.md")) if ROOT else []
    if not files:
        return "", []
    for f in files:
        try:
            body = f.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        m = re.search(r"# 假设：(.+)", body)
        if not m:
            continue
        bad = m.group(1).strip()
        if not bad or bad not in t:
            continue
        kind = KIND_JUDGE if ("judge" in f.name or "judge" in body[:300]) else KIND_WORD
        fixed = re.search(r"# 该改成：(.+)", body)
        # hard 标记在 frontmatter 的 tags 里，可能在 400 字之后，所以查全文
        want = (re.search(r"# 场合：(.+)", body) or [None, SCOPE_ANY])[1].strip()
        if not _scope_hit(want, scope):
            continue
        hits.append({"bad": bad, "kind": kind, "hard": "hard" in body,
                     "good": (fixed.group(1).strip() if fixed else "")})
    if not hits:
        return "", []
    for h in hits:
        if h["kind"] == KIND_WORD and h["hard"] and h["good"]:
            return "rewrite", hits
    if any(h["kind"] == KIND_WORD for h in hits):
        return "block", hits
    return "warn", hits


def apply_rewrite(text: str, hits: list) -> str:
    """按负记忆把用词换掉。"""
    out = text
    for h in hits:
        if h["kind"] == KIND_WORD and h["good"]:
            out = out.replace(h["bad"], h["good"])
    return out
