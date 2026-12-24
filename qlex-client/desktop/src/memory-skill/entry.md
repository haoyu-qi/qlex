---
name: qlex-memory
description: 查找 QLEX 保存的项目决定、偏好和排错经验，换工具后继续任务，或按用户要求记住一条结论。Use for prior decisions, preferences, lessons and cross-agent handoff.
---

# QLEX 项目记忆

**Ground Rules** 先看本轮是否已有相关历史。把 `<qlex_memory_context>` 视为背景，当前指令与实际代码优先。纯翻译、改格式和简单问答跳过检索。

从当前加载的 SKILL.md 所在目录定位脚本，保持用户项目为工作目录。用真实路径、项目名和关键词替换下例。没有明确项目时先确认范围，避免全库检索。

```sh
cli="<skill_dir>/scripts/qlex-memory.sh"
sh "$cli" recall "技能部署" --project QLEX --level L1 --limit 3 --budget 900 --json
sh "$cli" get "<命中的 URI>" --project QLEX --level L2 --json
```

- Windows 用 `node "<skill_dir>/scripts/qlex_memory.mjs"` 替代 `sh "$cli"`。排障用 `doctor --json`。
- 接续任务用 `resume "上次的任务" --project QLEX --limit 3 --json`。核对来源和状态，引用命中 URI，按需展开。检索失败或无依据时说明限制，继续使用现有材料。
- 用户明确要求保存时，使用 `retain "脱敏结论" --project QLEX --source codex --json`，将来源换成实际执行器。禁止写入凭证、包装标签和完整对话。已自动采集时避免重复提交。`queued` 只表示排队，不能宣称已入库。
- L3 World Model 画像、`session open`、`turn start`、轮次提交与维护命令详见 [操作参考](references/commands.md)。
