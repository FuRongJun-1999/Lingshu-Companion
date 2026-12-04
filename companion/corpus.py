# -*- coding: utf-8 -*-
"""他的语料库：检索「我平时怎么说话」。

口径（使用者 2026-12-04 定）：语料**完全用他自己的聊天对话**；
一句话他没这样说过，那就宁可不说了，或者去问他怎么说。

所以这个模块只回答一个问题：**这个话题，他以前是怎么开口的。**
它不教语法、不总结风格——直接给原句，让模型照着说。

语料不进仓库（是他的私人文），落点由 config 的 corpusDir 给。
两个来源分区：chat（他和 AI 伴侣的聊天，口语）优先于 dsh（工作会话，命令式）。
"""
import json
import pathlib
import re

#: 一个查询最多取几条
K = 4
MAX_CHARS = 120
#: 太短的（「嗯」「好」「继续」）不构成措辞样本
MIN_LEN = 6

_CJK = re.compile(r"[\u4e00-\u9fff]")


def _grams(text: str) -> set:
    """字符二元组。中文不用分词也够用，且不引依赖。"""
    t = re.sub(r"\s+", "", text or "")
    if len(t) < 2:
        return set(t)
    return {t[i:i + 2] for i in range(len(t) - 1)}


class Corpus:
    """只读语料检索。加载失败就当没有——语料是增强，不该拖垮主链。"""

    def __init__(self, root):
        self.root = pathlib.Path(root) if root else None
        self.rows = []
        self.error = ""
        if not self.root:
            return
        # chat 先加载：同样命中时它排前面（口语比工作命令更像「他说话」）
        for name, weight in (("chat_user.jsonl", 0), ("dsh_user.jsonl", 1)):
            f = self.root / name
            if not f.exists():
                continue
            try:
                for line in f.open(encoding="utf-8", errors="replace"):
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        r = json.loads(line)
                    except Exception:
                        continue
                    # 换行先压平：多行句子进 "- " 列表时会断行、丢前缀
                    t = re.sub(r"\s*\n+\s*", " ", str(r.get("text") or "")).strip()
                    if len(t) < MIN_LEN:
                        continue
                    self.rows.append({"t": t[:MAX_CHARS], "w": weight,
                                      "g": _grams(t), "src": str(r.get("src") or name)})
            except OSError as e:
                self.error = type(e).__name__ + ": " + str(e)[:100]

    def __len__(self):
        return len(self.rows)

    def search(self, query: str, k: int = K) -> list:
        """按字面重合取最像的几句话。中文短句重合度就够用，不做向量。"""
        q = _grams(query)
        if not q or not self.rows:
            return []
        scored = []
        for r in self.rows:
            inter = len(q & r["g"])
            if inter < 2:
                continue
            score = inter / (len(q) ** 0.5) - r["w"] * 0.6
            scored.append((score, r))
        scored.sort(key=lambda x: -x[0])
        out, seen = [], set()
        for _, r in scored:
            if r["t"] in seen:
                continue
            seen.add(r["t"])
            out.append(r["t"])
            if len(out) >= k:
                break
        return out

    def block(self, query: str, k: int = K) -> str:
        """注入用的段落。取不到就给空串，让调用方省掉这段。

        有一条**硬性偏好**：至少给一句长句（>=35 字）。
        实测她的话比他的短一半、逗号片段中位 6 字（他 15 字），
        短句她不缺，缺的是把话说完的长句——样本得照着缺口给。
        """
        hits = self.search(query, k)
        if not hits:
            return ""
        if not any(len(h) >= 35 for h in hits):
            for cand in self.search(query, k * 6):
                if len(cand) >= 35 and cand not in hits:
                    hits.append(cand)
                    break
        head = "## 他平时是这么说话的（原句，照这个口气）"
        body = "\n- ".join(hits)
        return (head + "\n- " + body + "\n"
                "以上是他真说过的原句。用词、长短、口气都照它来；规则只是补充。")
