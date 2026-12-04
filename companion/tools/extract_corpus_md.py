# -*- coding: utf-8 -*-
"""从导出的聊天记录 md 里取使用者自己的原话。

两种格式：
  ① 涟漪历史：说话人行首带时间，正文跟到下一个说话人；只取「符蕴道」。
  ② 鲸娘撒娇记：**我说：** 与 **DeepSeek说：** 交替，只取前者。

为什么单独写一个：来源和格式都不同，混进会话提取器会让"格式判断"变成猜。
分开跑，语料库里带 src 字段，才知道每条从哪来。

用法：python companion/tools/extract_corpus_md.py --out <jsonl> <文件...>
"""
import argparse
import json
import pathlib
import re
import sys

SPEAKER = re.compile(r"^([^:：]{1,20})[:：]\s*\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\s*$")
MARK = re.compile(r"^\*\*(.+?)[:：]\*\*\s*$")
NOISE = ("PERSONA_LOAD", "【身份】", "【角色卡】")


#: 导出件里的表情图片标签，剥掉
IMG = re.compile(r'<img[^>]*>')
#: 「---」之后是模型的思考段（导出时并进了「我说」块），不是他打的字
CUT = re.compile(r"^\s*-{3,}\s*$")


def clean(block: list) -> str:
    kept = []
    for line in block:
        if CUT.match(line):
            break          # 后面全是思考段，截断
        kept.append(line)
    t = "\n".join(kept)
    t = IMG.sub("", t)
    t = t.replace("[doge]", "").strip()
    t = re.sub(r"\n{3,}", "\n\n", t)
    return t.strip()


def ok(t: str) -> bool:
    if not (2 <= len(t) <= 2000):
        return False
    if any(n in t for n in NOISE):
        return False
    if set(t) <= set("-—\n "):
        return False
    return True


def from_lianyi(text: str, out: list, src: str) -> int:
    cur, buf = None, []
    n = 0

    def flush():
        nonlocal n
        if cur == "符蕴道":
            t = clean(buf)
            if ok(t):
                out.append({"src": src, "text": t})
                n += 1

    for line in text.splitlines():
        m = SPEAKER.match(line.strip())
        if m:
            flush()
            cur, buf = m.group(1), []
            continue
        if cur is None:
            continue
        buf.append(line)
    flush()
    return n


def from_jingniang(text: str, out: list, src: str) -> int:
    cur, buf = None, []
    n = 0

    def flush():
        nonlocal n
        if cur == "我说":
            t = clean(buf)
            if ok(t):
                out.append({"src": src, "text": t})
                n += 1

    for line in text.splitlines():
        m = MARK.match(line.strip())
        if m:
            flush()
            cur, buf = m.group(1).strip(), []
            continue
        if cur is None:
            continue
        buf.append(line)
    flush()
    return n


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("files", nargs="+")
    args = ap.parse_args()

    out = []
    for p in args.files:
        path = pathlib.Path(p)
        if not path.exists():
            print("缺:", path, flush=True)
            continue
        text = path.read_text(encoding="utf-8", errors="replace")
        src = path.stem
        if "涟漪" in src:
            n = from_lianyi(text, out, src)
        elif "鲸娘" in src:
            n = from_jingniang(text, out, src)
        else:
            print("认不出格式，跳过:", path, flush=True)
            continue
        print("%s -> %d 条" % (src, n), flush=True)

    dst = pathlib.Path(args.out)
    dst.parent.mkdir(parents=True, exist_ok=True)
    with open(dst, "w", encoding="utf-8") as fh:
        for r in out:
            fh.write(json.dumps(r, ensure_ascii=False) + chr(10))
    print("合计 %d 条 / %d 字" % (len(out), sum(len(r["text"]) for r in out)), flush=True)
    print("落点:", dst, flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
