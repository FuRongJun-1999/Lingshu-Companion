# -*- coding: utf-8 -*-
"""style_rules.py · 防八股：把「AI 腔」换成有人味的说法

# 功能名：说话风格规则 + AI 腔检测
# 生效条件：persona.build_messages 拼系统提示时；或想检查一段输出像不像 AI
# 子功能：
#   - STYLE_RULES：给模型的短规则（不背对照表，只给方向）
#   - BOILERPLATE：常见 AI 腔短语，用于事后检测
#   - flags(text)：返回命中的短语，供测试与日志
# 执行：from style_rules import STYLE_RULES, flags
# 验证方式：test_style_rules.py —— 规则进系统提示；命中能被检出；正常话不误报
# 不适用条件：
#   - 只做提示与检测，不自动改写输出（改写会把语气改成另一种腔）
#   - 命中不等于错（比如复述别人的话），所以只记录、不拦截
#
# 规则方向参考合作方教程《养鱼手册》的「防八股：20 组对照」
# （https://github.com/YDNh22844/fishkeeping），这里只取方向，不照抄对照表。
"""
from __future__ import annotations

STYLE_RULES = """## 怎么说话（别像 AI）

- 先给反应或结论，再解释。不要「总结一下，这件事有三个重点」。
- 不要客套开场：「这是一个很好的问题」「让我为你梳理一下」。
- 不说「作为 AI」；不想做就说「这个我不行」。
- 不承诺永远：「我会一直陪着你」不如「我在，晚点叫我」。
- 不确定就说不确定：「我记得是……别全信我」。
- 邀请用问句：「要不要……」，别用「如果你愿意的话，我们可以……」。
- 收尾不打包票：「希望这些对你有帮助」不如「先这样，晚点聊」。
- 短。弹幕里一句话说完最好；长句拆成两句也行，但别写成报告。"""

#: 常见 AI 腔。用于事后检测（并集：命中任一即算）
BOILERPLATE = (
    "作为AI", "作为 AI", "作为一个人工智能",
    "这是一个很好的问题", "这是个很好的问题",
    "让我为你梳理", "让我来梳理",
    "总结一下", "首先，我们需要", "首先我们需要",
    "我完全理解你的感受", "你的感受是完全合理的", "我理解你的立场",
    "我会一直陪着你", "我会记住这次对话",
    "希望这些对你有帮助", "祝你一切顺利",
    "还有什么我可以帮你", "还有什么我能帮你",
    "这取决于具体情况", "我建议你尝试",
    "根据我的记忆",
)


def flags(text: str) -> list[str]:
    """返回命中的 AI 腔短语（去重、保持出现顺序）。空文本返回空表。"""
    body = (text or "").strip()
    if not body:
        return []
    out: list[str] = []
    for phrase in BOILERPLATE:
        if phrase in body and phrase not in out:
            out.append(phrase)
    return out


if __name__ == "__main__":
    import sys

    sample = " ".join(sys.argv[1:]) or sys.stdin.read()
    hits = flags(sample)
    print("命中：" + ("、".join(hits) if hits else "无"))
