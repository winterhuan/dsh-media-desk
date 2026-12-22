# 研究、策划与制作

读取当前作品、选定材料、人物与创作角度、语气、风格和启用规则。用户要求重新生成时也保留已有来源及已确认的修改要求。

## 研究与策划

Read writing preferences before planning. If the work already links Wiki pages in `sources`, read those pages and their underlying raw sources first, then expand through the bound Wiki with llm-wiki (using `.agents/skills/llm-wiki/scripts/wiki-lint.py query <keyword>` when present to surface counterexamples, boundaries and `contested` notes). If an outline or angle was already agreed in the current conversation (for example via `content-research-writer`), follow it directly. Use selected material, style and active rules within their scope. Read the selected author sample and follow its expression, sentence breaks, reasoning, storytelling and transitions; do not copy its claims or wording. Return dated sources and evidence limits.

按证据展开机制、权衡与限制；参数、引用和实验结论要能回到来源。翻译引用标明意译，不冒充原话；缺失信息保留未知，不虚构个人实测或经历。标题与篇幅遵循本次请求、体裁及适用偏好。

策划包含标题、关键事实、论述结构和来源。需要图片时附封面、配图或分镜画面要求，写清正文对应位置；需要口播时附景别、画面、台词、时长和统一人物设定。图片数量根据内容和本次明确要求决定，上限以工具定义为准；文章通常使用封面和插图，脚本按需要安排分镜，文字稿也可保留画面规划供之后制作。

## 成稿与自检

Write a complete Markdown article in natural paragraphs, or a spoken script with one sentence per line, based on the plan, facts and sources. Use this task's recorded writing preferences. Check every enabled rule and fix violations before delivery.

沿作品选定的唯一风格基座写作：当作品选定的是 Wiki 写作技能（`skill:article-writer`、`skill:human-writing`、`skill:khazix-writer` 等）时，独占遵循该技能，不与内置风格卡或其他写作技能叠加；选用 `human-writing` 时，交稿前运行 `python3 .agents/skills/human-writing/scripts/check_prose.py <作品路径>`（Windows 用 `python`）并清除所有硬禁令；选用 `khazix-writer` 时按其 `references/quality-check.md` 自检。未显式选定风格基座时默认按需读取 `article-writer`。保留作品体裁；局部修改不重走整篇研究。研究、写作与选定媒体连续推进，仅缺关键定位时追问。

Agent 直接写入当前正文文件；若更新了 frontmatter 的 Wiki `sources`，同步维护 `wikiLinks`（`["[[path-without-md|标题]]"]`）以便 Obsidian 图谱即时可见。每条规则记录适用或不适用的判断及具体段落依据，不能把发现的违规留给用户修复。事实、引用与来源另行核对；完整结构和合法字段不证明语义正确。完成后运行文件校验，修复错误，再读取写后版本。用 media_desk_complete 提交 requestId、expectedContent、plan 与 result.sources/ruleChecks；`expectedContent` 是 `{workId:{revision,sha256}}`，取写后重新读取的版本；标题及来源必须与文件一致，不提交正文副本。独立模式使用 commit source:file（先直接编辑已登记 Notes 文件，再 validate，最后传新 expectedContent 提交），见 plugin-adapter.md。完成回执立即生效，不依赖最后一条回复成功；没有回执的文件保留为草稿。首次接受固定 AI 原稿，后续编辑不更换它。

## 图片与分镜

插件制作由完成接口提交媒体计划，运行时调度共用生图执行器，Agent 不重复生成。独立图片任务或用户要求修改图片时，将画面要求交给全局 [image-generation](../../image-generation/SKILL.md)。Media Desk 提供用途、正文对应关系和素材身份，生图技能执行生成或编辑并检查实际图像。改用外置 image-generation 并由 `asset` 关联图片时，`begin` 必须显式传 `withImages: false`，避免 plugin 模式 Host 自动发起重复付费生图并导致 `asset` 409 冲突。

- 封面有明确主体与构图，底部留出标题空间，默认无文字、无 logo。
- 配图对应文章机制或场景，保持统一视觉语言。
- 分镜默认黑白铅笔线稿、16:9 横向、满画面、无边框和编号，保持人物、服装、位置与场景一致。
- 用户指定文字或其他风格时沿用其要求。只重画指定目标，保留其他素材。
- 生成结果保留本地文件、来源与对应关系。业务登记和图片校验分别核对；保存失败先恢复已有图片，不重新生成。

视频封面文字需要编辑时提供已生成封面和精确文字，保留原图与编辑结果。视频剪辑与平台发布不属于当前制作交付。

## 导出

整理当前正文、来源、分镜表和可用图片，记录正文版本与缺失项。需要新的导出副本时使用新目录，避免混合旧正文和新策划。Agent 写入导出文件后检查实际文件、图片引用与内容一致性。
