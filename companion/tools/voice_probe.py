# -*- coding: utf-8 -*-
"""人机味探针：改完话术规则后重跑一次，看分数退没退。

口径来自使用者 2026-12-04 给的一张对照图：左边是「人类正常说话」，
右边是「DeepSeek 式」——把直白回应换成有分量的重句，靠
「这话 / 这事 / 这笔账 / 这个问题」起势。

判据就是图自己给的：右边那套提词出现即记 AI 味。
每句都带「亲爱的」**不算**问题——使用者自己就这么说，她学他正好。

用法：
    python companion/tools/voice_probe.py            # 不带记忆（基线）
    python companion/tools/voice_probe.py --memory   # 带记忆（真装配）
"""
import argparse
import pathlib
import sys

sys.path.insert(0, str(__import__("os").environ.get("MDCG_REPO", "D:/program/dsh-memory-main")))
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import qq_bridge as q

#: 图右侧的提词腔特征
AI_MARKS = ("这话", "这事", "这笔账", "这个问题", "你这话", "我心里有数", "我记着",
            "我守着", "我先不接", "你自己信")

#: 图左侧的输入
CASES = ["晚安。", "你想说啥？", "好的。", "我承认你是对的。", "我知道了。",
         "你说得有道理。", "你别骗我。", "我不会忘记的。", "你继续说。",
         "我不想回答。", "你说得太过了。"]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--memory", action="store_true")
    args = ap.parse_args()

    c = q.Companion()
    llm = c.llm
    conv = "private:" + q.OWNER_QQ
    hit = 0
    for text in CASES:
        if args.memory:
            mems = c.mem.search(text, k=4, allow_private=True)
            parts = [c.self_block("private"), c.recall_block(conv, text),
                     c.corpus.block(text),
                     q.fmt_mem(mems, c.trust, audience="private")]
        else:
            parts = []
        system = q.build_system(c.soul, chr(10).join(p for p in parts if p))
        raw = llm.chat(system, q.fmt_msgs([{"qq": q.OWNER_QQ, "nick": "furongjun",
                                            "text": text}])
                       + chr(10) + chr(10) + "他在跟你私聊。")
        reply = q.finalize_reply(raw[:300]) if not raw.startswith("__ERR__") else "(ERR)"
        marks = [m for m in AI_MARKS if m in reply]
        hit += 1 if marks else 0
        print(("【AI味】" if marks else "【人话】") + text)
        print("    -> " + reply[:80])
    print()
    print("命中 AI 味: %d / %d" % (hit, len(CASES)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
