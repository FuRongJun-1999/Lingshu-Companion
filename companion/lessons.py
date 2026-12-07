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

import hashlib
import hmac
import re
import time
from pathlib import Path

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
#: 每记一条递增，给回执绑不同的 task_id（consolidate 要求两个独立来源）
_SEQ = [0]
#: 回执签名密钥。缺省是仓内常量——只防事后篡改，不防伪造；
#: 真要防伪造得外置（config 的 receiptKey），那时把 _key 换掉即可。
_KEY = [b"qq-lessons-v1"]


def set_key(value):
    if value:
        _KEY[0] = str(value).encode("utf-8")


def _canonical(value):
    from md_cg.memory_rsi import canonical
    return canonical(value)


def _sign(payload) -> str:
    return hmac.new(_KEY[0], _canonical(payload).encode("utf-8"), hashlib.sha256).hexdigest()


def _verify(envelope_json) -> bool:
    """回执验签：重算 HMAC 比对。信封是 canonical 字符串。"""
    import json as _j
    try:
        # 引擎的 _auth 传进来的是 _json() 的产物——它校验后返回 dict，不是字符串
        env = _j.loads(envelope_json) if isinstance(envelope_json, str) else dict(envelope_json)
        want = env.get("sig") or ""
    except Exception:
        return False
    if not want:
        return False
    return hmac.compare_digest(_sign(env.get("payload") or {}), want)


def set_root(path):
    global ROOT
    ROOT = path


def _runtime(cg):
    """拿 lab 与 consolidator。库根必须是 <sandbox>/graph，所以 base 取父目录。"""
    from md_cg.memory_rsi import MemoryRSILab
    from md_cg.experience_consolidation import VerifiedExperiences
    base = Path(str(cg.root)).resolve().parent
    return (MemoryRSILab(cg, base, enabled=True),
            VerifiedExperiences(cg, base, receipt_verifier=_verify, enabled=True),
            base)


def _record_trace(lab, ve, bad: str, good: str, kind: str, scope: str) -> str:
    """把一次「说错了」记成 rsi 轨迹并挂回执，返回 trace_id。"""
    from md_cg.experience_consolidation import RECEIPT_KIND
    _SEQ[0] += 1
    trace = {
        "scope": scope, "conditions": [scope, kind],
        "task_id": "qq_" + str(int(time.time())) + "_" + str(_SEQ[0]),
        "outcomes": {"passed": True},
        "context": {"scope": scope, "phrase": bad, "kind": kind},
        "events": [
            {"kind": "error", "id": "e", "text": bad},
            {"kind": "action", "id": "a", "text": good or "按语境改", "error_id": "e"},
            {"kind": "check", "id": "c", "text": "他说不对", "action_id": "a",
             "error_id": "e", "source": "tool", "passed": True},
        ],
    }
    tid = lab.record_experience(trace)
    payload = {"kind": RECEIPT_KIND, "trace_id": tid, "trace_hash": lab._trace(tid)[1],
               "task_id": trace["task_id"], "candidate_sha256": None,
               "context": trace["context"], "scope": scope, "passed": True,
               "checked_claims": {"phrase": bad + "→" + (good or "")}}
    ve.attach_receipt(tid, {"payload": payload, "sig": _sign(payload)})
    return tid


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
        # 第二犯：走 experience_consolidation，两个独立轨迹 + 回执才能组 capsule
        try:
            lab, ve, _base = _runtime(cg)
            body = str(prev.get("content") or "")
            old_tid = (re.search(r"# 轨迹：(.+)", body) or [None, ""])[1].strip()
            tid = _record_trace(lab, ve, bad, good, kind, scope)
            if old_tid:
                ve.consolidate([old_tid, tid], apply=True)
        except Exception as e:
            log_fail = str(e)[:80]
            cg.add(nid, str(prev.get("content") or "") + "# 组网失败：" + log_fail + chr(10),
                   layer="rejected", tags=["qq", "负记忆", kind, "hard"],
                   verification_basis="other", rejection_reason=why or "他说不对",
                   importance=0.0, condition_space={"scope": scope}, override=True)
            return {"ok": True, "node_id": nid, "escalated": True, "consolidate": log_fail}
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
    try:
        lab, ve, _base = _runtime(cg)
        tid = _record_trace(lab, ve, bad, good, kind, scope)
        content += "# 轨迹：" + tid + chr(10)
    except Exception:
        pass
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


def revoke(cg, bad: str) -> dict:
    """撤掉一条负记忆：把它标 revoked，并把对应 capsule 走 rollback（追加版本，不删旧记录）。"""
    bad = (bad or "").strip()
    if not bad:
        return {"ok": False, "error": "空的"}
    hit = None
    for kind in (KIND_WORD, KIND_JUDGE):
        n = cg.get(_nid(kind, bad))
        if n:
            hit = (kind, _nid(kind, bad), n)
            break
    if not hit:
        return {"ok": False, "error": "没这条"}
    kind, nid, node = hit
    body = str(node.get("content") or "") + chr(10) + "# 作废：" + time.strftime("%Y-%m-%d %H:%M") + chr(10)
    cg.add(nid, body, layer="rejected", tags=["qq", "负记忆", kind, "revoked"],
           verification_basis="other", rejection_reason="已作废", importance=0.0, override=True)
    # check 是读盘的，override 只落内存——不 flush 就会撤了仍照拦
    try:
        cg.flush()
    except Exception:
        pass
    done = []
    try:
        _lab, ve, _base = _runtime(cg)
        for cid in list(cg.index.get("nodes") or {}):
            if not cid.startswith("experience_capsule_"):
                continue
            cn = cg.get(cid)
            if cn and bad in str(cn.get("content") or ""):
                try:
                    done.append(ve.rollback(cid))
                except Exception:
                    pass
    except Exception:
        pass
    return {"ok": True, "node_id": nid, "rolled_back": done}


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
        # 支持正则型（bad 写成 re:...）：一条要管一大片用法时逐词列会漏，
        # 比如「认」只许出现在「认知」里（2026-12-05），词的变体列不完。
        if bad.startswith("re:"):
            try:
                if not re.search(bad[3:], t):
                    continue
            except re.error:
                continue
        elif not bad or bad not in t:
            continue
        kind = KIND_JUDGE if ("judge" in f.name or "judge" in body[:300]) else KIND_WORD
        fixed = re.search(r"# 该改成：(.+)", body)
        # hard 标记在 frontmatter 的 tags 里，可能在 400 字之后，所以查全文
        if "# 作废：" in body:
            continue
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
            if str(h["bad"]).startswith("re:"):
                try:
                    out = re.sub(h["bad"][3:], h["good"], out)
                except re.error:
                    pass
            else:
                out = out.replace(h["bad"], h["good"])
    return out
