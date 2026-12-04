# -*- coding: utf-8 -*-
"""抽取语料：从 DSH 会话里取使用者自己的原话。

口径（使用者 2026-12-04 定）：语料**完全用他自己的聊天对话**。
所以宁可少收，不能把机器注入的模板当成他说的话。

过滤分两层：
  ① 结构层：只收 user/message 的 text 片段；整段跳过子代理会话
     （子代理的"用户消息"是父代理派下来的任务说明，不是人打的字）。
  ② 内容层：机器注入有固定特征（<system-reminder>、runtime context、
     approval policy changed…），一律丢；且必须像人话。

像人话的判据故意保守三条同时成立：
  · 含中文（他中文工作；纯英文的例外由 --allow-latin 放开）
  · 长度 2..2000
  · 不是以已知模板词开头

用法：
    python companion/tools/extract_corpus.py --sessions <dir> --out <jsonl> [--report]

输出 JSONL：{"ts","session","cwd","text"}。
语料是他的私人文，落点放在仓库之外。
"""
import argparse
import json
import pathlib
import re
import sys
import time

#: 机器注入的固定特征，命中任一即丢
NOISE = (
    "<system-reminder>",
    "Current runtime context",
    "The approval policy changed",
    "automatically generated checkpoint",
    "This is an automatically generated",
    "Your final answer is delivered automatically",
    "The following workspace instructions",
    "上一条消息因输出短句已被截断",
    "[Request interrupted",
    "[model changed:",
    "Tokens prefixed with @",
    "A skill is a reusable set",
    "Continue from where you left off",
    "由 untrusted-memory 标签包裹",
    "Repeated tool call detected",
    "<goal_round>",
    "## 你现在的目标",
    "## 继续目标",
    # 粘贴进来的角色卡不是他打的字
    "【角色卡】",
    "【身份】",
)

#: 以这些开头的一律当机器写的（定时任务投递、续接提示等）
NOISE_PREFIX = (
    "定时任务",
    "Scheduled task",
    "Continue",
    "[",
)

CJK = re.compile(r"[\u4e00-\u9fff]")


def looks_human(t: str, allow_latin: bool = False) -> bool:
    s = (t or "").strip()
    # 太长的一律当"粘贴"：角色卡、报错、文档都是复制的，不是他自己的措辞
    if not (2 <= len(s) <= 800):
        return False
    if any(m in s for m in NOISE):
        return False
    if s.startswith(NOISE_PREFIX):
        return False
    if not allow_latin and not CJK.search(s):
        return False
    return True


def collect(path, dctx, out, allow_latin=False):
    """返回 (条数, 跳过原因)。整份文件级跳过时原因非空。"""
    import io
    try:
        fh = open(path, "rb")
    except OSError:
        return 0, "open"
    got = 0
    head_done = False
    try:
        reader = io.TextIOWrapper(dctx.stream_reader(fh, read_across_frames=True),
                                  encoding="utf-8", errors="replace")
        for line in reader:
            line = line.strip()
            if not line:
                continue
            try:
                o = json.loads(line)
            except Exception:
                continue
            if not head_done:
                head_done = True
                if o.get("type") == "session":
                    if o.get("origin") == "subagent" or (o.get("delegationDepth") or 0) > 0:
                        return 0, "subagent"
                    cwd = o.get("cwd") or ""
                    continue
                cwd = ""
            if o.get("type") != "user/message":
                continue
            # user/message 的 data 里**直接**是 content，没有 message 外壳（踩过）
            for part in ((o.get("data") or {}).get("content") or []):
                if part.get("type") != "text":
                    continue
                t = (part.get("text") or "").strip()
                if not looks_human(t, allow_latin):
                    continue
                out.append({"ts": o.get("time") or 0,
                            "session": path.parent.name,
                            "cwd": cwd,
                            "text": t})
                got += 1
    except Exception:
        return got, "read-error"
    finally:
        fh.close()
    return got, ""


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--sessions", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--allow-latin", action="store_true")
    ap.add_argument("--report", action="store_true", help="只统计不写盘")
    ap.add_argument("--limit", type=int, default=0)
    args = ap.parse_args()

    import zstandard as zstd
    dctx = zstd.ZstdDecompressor()
    root = pathlib.Path(args.sessions)
    files = sorted(root.rglob("session.v4.jsonl.zstd"))
    if args.limit:
        files = files[:args.limit]
    print("会话文件:", len(files), flush=True)

    out, seen = [], set()
    reasons = {}
    t0 = time.time()
    for i, f in enumerate(files, 1):
        buf = []
        _, why = collect(f, dctx, buf, args.allow_latin)
        if why:
            reasons[why] = reasons.get(why, 0) + 1
        for r in buf:
            k = r["text"]
            if k in seen:
                continue
            seen.add(k)
            out.append(r)
        if i % 300 == 0:
            print("  进度 %d/%d  %d 条  %.0fs" % (i, len(files), len(out), time.time() - t0), flush=True)

    out.sort(key=lambda r: r["ts"])
    print("跳过统计:", reasons, flush=True)
    chars = sum(len(r["text"]) for r in out)
    print("结果：%d 条 / %d 字" % (len(out), chars), flush=True)

    if args.report:
        for r in out[:40]:
            print("  |", r["text"][:90].replace(chr(10), " "))
        return 0

    p = pathlib.Path(args.out)
    p.parent.mkdir(parents=True, exist_ok=True)
    with open(p, "w", encoding="utf-8") as fh:
        for r in out:
            fh.write(json.dumps(r, ensure_ascii=False) + chr(10))
    print("落点:", p, flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
