# -*- coding: utf-8 -*-
"""门禁：公开面不许出现本机具体路径。

判据（纪律第 15 条）：公开产物里的路径写相对路径；本机绝对路径以中性占位代。

分开两档，因为感染范围不一样：
  · 作者本机的布局（D:/2_ai、C:/Users/<名>、E:/）——别人照抄就错，**必改**；  path-ok
  · 通用约定位（D:/program/、D:/dsh-home）——作为默认值可接受，**放行**。

退出码：0 = 有违规，1 = 干净（沿用本仓其它门禁的 0/非 0 习惯前先看 README，
这里按"有问题就要红"给 0/1：红时返回 0 会误判，故违规返回 1）。
"""
import re
import subprocess
import sys

#: 作者本机的痕迹，命中即违规
BAD = (
    (re.compile(r"[A-Za-z]:[\\/]2_ai\b"), "作者本机工作盘"),
    (re.compile(r"[Cc]:[\\/]Users[\\/](?!<)[A-Za-z0-9_.-]+"), "作者家目录"),
    (re.compile(r"\bE:[\\/]"), "作者另一块盘"),
)

#: 扫这些后缀
SUFFIX = (".py", ".md", ".json", ".ps1", ".bat", ".js", ".cjs")
#: 这些文件里出现本机路径属正常（是给使用者改的样例）
SKIP = ()
#: 行内豁免：文档要举反例时在行尾带上这个标记，整行跳过
OK_MARK = "path-ok"


def tracked() -> list:
    out = subprocess.run(["git", "ls-files"], capture_output=True, text=True,
                         encoding="utf-8", errors="replace")
    return [p for p in out.stdout.splitlines()
            if p.endswith(SUFFIX) and not p.endswith(SKIP)]


def main() -> int:
    bad = []
    for name in tracked():
        try:
            with open(name, encoding="utf-8", errors="replace") as fh:
                for i, line in enumerate(fh, 1):
                    if OK_MARK in line:
                        continue
                    for pat, why in BAD:
                        m = pat.search(line)
                        if m:
                            bad.append((name, i, why, m.group(0)))
        except OSError:
            continue
    for name, i, why, hit in bad:
        print("%s:%d  %s  %s" % (name, i, why, hit))
    print()
    print("违规 %d 处" % len(bad))
    return 0 if not bad else 1


if __name__ == "__main__":
    sys.exit(main())
