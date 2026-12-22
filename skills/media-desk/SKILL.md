---
name: media-desk
description: Collect ideas and sources, research and write articles or spoken scripts, revise works, plan visual assets, schedule publication, review metrics and learn reusable writing rules. Use for a continuing editorial workflow around the user's saved works.
---

# Media Desk

围绕同一件作品，把灵感、研究、成稿、修改、素材、排期和复盘连起来。Agent 直接读取、写入和修改内容文件；`media-desk` CLI 提供登记信息读取与文件校验。

## 从当前作品继续

先确认会话作用范围、目标作品、绑定 Wiki 根目录、当前正文、来源和已启用偏好。作品助手处理当前作品；工作台助手处理全局查询、风格和通用规则。两者通过文件共享成果，聊天记录各自保留。后续 Wiki 操作明确使用绑定根目录（WIKI_PATH 或 CLI --wiki），不能静默使用另一份默认 Wiki。已有作品从当前文件继续，不因缺少会话记忆从头生成；改稿与规则学习再读取对应的固定 AI 原稿。当前对话中的修改总结可直接使用，没有独立总结文件也可比较原稿与当前正文。

## 业务流程

按用户当前任务进入所需环节，不要求每次走完全部流程。

| 环节 | 输入与交付 | 详细流程 |
|---|---|---|
| 收集灵感与材料 | 保留来源、日期、摘录范围，形成可继续研究的选题 | [workbench.md](references/workbench.md) |
| 研究与策划 | 读取写作偏好，核对证据，形成论点、结构和画面要求 | [production.md](references/production.md) |
| 成稿与自检 | 按体裁写正文，逐条检查启用规则，修正后保存文件 | [production.md](references/production.md) |
| 改稿与版本 | 根据反馈直接改当前正文，保留作品身份、来源和固定原稿 | [editing.md](references/editing.md) |
| 图片与分镜 | 将画面要求交给全局 [image-generation](../image-generation/SKILL.md)，检查并关联结果 | [production.md](references/production.md) |
| 排期、反馈与复盘档案 | 记录发布表现和读者反馈，从复盘报告提出 Wiki 更新或创建选题 | [review.md](references/review.md) |
| 复盘与规则学习 | 比较原稿、当前稿和反馈，与已有规则去重，保存待审提案 | [learning.md](references/learning.md) |

作者样文提炼和个人文风设置也按 [learning.md](references/learning.md) 执行。文件缺失、冲突或保存中断时读取 [recovery.md](references/recovery.md)。

## 内容与偏好

- 当前正文是可编辑文件；来源材料与固定 AI 原稿保持各自角色。保留已登记身份、语言、frontmatter 和全部仍有效来源，不覆盖固定原稿。
- 研究知识库时使用实际生效的 `llm-wiki` 及该库指令。知识综合提供事实，用户明确选定的作者样文提供文风；保留来源日期和证据范围。
- 偏好依次采用：本次明确要求、适用且启用的规则、本作品所选风格、个人语气、通用写作建议；事实与来源约束始终生效。开始制作时记录当前语气、选定风格和启用规则。本次制作使用这些版本，交稿前逐条检查适用范围并修正违规；自检是模型报告。
- 修改反馈用于解释修改原因。篇幅、源码参数、commit 和实验数字不自动成为通用偏好；未确认的 review 意见单列。
- 规则提案写明适用范围、修改依据、观察到的改写示例及相近规则，等待用户审阅启用。停用规则不因导出旧写作 skill 而恢复。
- 排期不自动发布。单图失败保留正文和其他素材，结果不明先核对文件，不重复整个付费生成任务。

## 文件操作与交付

需要定位文件、读取登记信息或校验时使用同一 npm 包提供的 `media-desk read/validate`，用法及文件格式见 [runtime.md](references/runtime.md)。Agent 用已有文件工具直接修改，再校验并修复；CLI 不代写、不自动修复、不登记或接受成果。

返回作品身份、当前文件、已完成环节和待审提案。校验通过只说明文件符合规则；尚未登记、缺来源、素材失败或界面未接续的事项分别说明。制作完成用 media_desk_complete 或执行适配的 commit source:file 接受实际文件；`expectedContent` 传 `{workId:{revision,sha256}}`（从 read 返回的当前版本读取），校验本身不登记完成。插件调度的图片由共用执行器生成，不为同一计划再次生图；改用外置 image-generation 并由 asset 关联时，`begin` 必须显式传 `withImages: false`。ops 可用 `set_format` 切换 article/script，格式与校验细节见 [plugin-adapter.md](references/plugin-adapter.md)。
