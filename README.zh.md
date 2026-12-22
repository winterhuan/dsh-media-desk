---
description: "在 DeepSeek Harness 中收集灵感、直接编辑 Wiki Notes 作品、继续原生会话、生成脚本与图片并安排发布。"
kind: "package-bundle"
---

# @winterhuan/dsh-media-desk

[English](README.md) | 中文

## 概要

通过 DSH 侧栏工作台收集灵感、直接编辑 Wiki Notes 中已登记的作品 Markdown、生成脚本与分镜并安排发布日历。每篇作品和全局助手都可使用持续的 DSH 原生会话与 Media Desk 创作 preset。全局生图 skill 通过选定服务或兼容的已注册工具执行图片生成。发布仍由用户手动完成。

## 目录

- [使用此包](#use-this-package)
- [开发](#development)
- [理解实现](#understand-the-implementation)
- [进一步阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## 使用此包

将固定 Git 发布包安装到独立的 DSH `0.3.0-rc.2` Web profile，再打开 DSH 输出的地址。发布包包含已构建的浏览器入口：

```sh
dsh --profile media-desk-dev --from-default-profile web --dump-config
dsh plugin --profile media-desk-dev add github:winterhuan/dsh-media-desk#v2.7.0-winter.24
dsh --profile media-desk-dev --port 0 --no-open
```

从侧栏打开「自媒体工作台」。安装包包含 Host 入口和浏览器产物。上游 npm 包与本 fork 共用面板 ID、路由和数据；同一个 profile 只启用其中一个。工作台状态和设置保存在 `<DSH_HOME>/media-desk/`，默认 home 为 `~/.dsh`；已登记的作品文字位于 Wiki Notes。[使用指南](GUIDE.zh.md)说明五个视图、原生输入、图片、恢复和文件导出。

工作台可选注册到 better-sidebar。顶栏与设置显示本 fork 的 Git 发布版本：成功检查缓存一小时，失败后可在 30 秒后重试，不自动安装更新。本仓库的[市场索引](index.json)列出固定 Git 发布包；`pnpm run index` 从对应的既有发布标签重新生成索引。[上游介绍页](site/index.html)保留原项目说明，并提供本 fork 的入口。

<a id="shared-skill"></a>
### 共用 Media Desk skill

[Media Desk skill](skills/media-desk/SKILL.md)围绕同一作品组织材料收集、研究、策划、成稿、改稿、图片、排期和复盘。同一 Agent 按任务加载业务参考、llm-wiki 和选定写作技能，连续完成研究、写作和所需媒体。Agent 直接编辑内容文件，创作流程不按执行环境分叉。

同一个 npm 包提供 `media-desk` CLI。`read` 返回登记信息和当前文件字节；`validate` 校验身份、格式及可选的预期指纹。两者都不写正文、快照、索引或回执。Agent 修复文件后再次校验。在包目录中先运行：

```sh
node scripts/media-desk-read.mjs --help
```

插件读取时投影已登记文件的有效修改，并自动将 `notes/preferences/rules/` 中有效的新规则文件登记为待审提案。CLI 可读取未登记提案，但不写入登记数据。启用仍需用户审阅；其他新内容登记、指标、排期和媒体接受由插件管理。[文件与 CLI 参考](skills/media-desk/references/runtime.md)说明格式、重复与无效文件处理、删除和当前限制。

<a id="global-image-skill"></a>
### 全局生图 skill

独立的 [image-generation skill](skills/image-generation/SKILL.md)面向所有项目管理渠道选择、生成、编辑和视觉检查。将 `skills/image-generation` 链接到助手的全局技能目录。其 HTTP 脚本仅使用 Node 标准库，整个技能目录可脱离本包运行。内置 Codex 和明确指定的 Lupi 请求使用各自已安装技能。[HTTP 参考](skills/image-generation/references/http.md)说明独立配置、执行和回执。

Media Desk 提供封面、配图与分镜要求并登记返回文件。插件后台任务把已有图片设置传给同一 skill 的 HTTP 或 DSH 工具脚本，每张图无需启动模型轮次解释技能。Session 编排、限流调度、媒体接受和保存恢复仍由插件负责。独立生图默认读取用户级全局 `.env` 的 IMAGE_URL 和 IMAGE_API_KEY，支持项目或调用方覆盖；优先顺序见 HTTP 参考。安装技能不会迁移凭据。

<a id="native-conversations"></a>
### 原生会话

“工作台助手”处理全局查询、风格与复盘，“作品助手 · 标题”处理绑定作品；两者共享 Wiki 文件，各自保留对话。内嵌助手显示 DSH 普通会话，提供原生输入、模型选择、工具历史、问答和批准。**全屏对话**入口（以及顶栏外跳图标）会在工作区全屏打开同一个 Session。新作品 Session 使用作品标题；全局 Session 使用独立的助手标题。开始新对话会停止活动工作，保留已结算的脚本与媒体。原生重命名会保留。关闭工作台或重启 DSH 后仍保留关联的 Session，可以从工作台或原生工作区树重新打开。

在**复盘**中粘贴后台数据或评论，工作台助手会核对作品归属，有歧义时先询问。同一作品同一平台只计最新一条有数值的累计快照，补记评论会保留原快照。复盘比较自动生成的 Wiki 区块以外的正文，报告保存到 `notes/reviews/`。可以从报告发起关联来源的选题创作，或让助手列出拟更新的 Wiki 页面和证据，确认后再写入。

新关联使用现有的 `WIKI_PATH` 目录，未设置时使用 `~/wiki`。Host 配置 `wikiPath` 覆盖该选择。Wiki 同时确定工作区和 `<Wiki>/notes` 根目录；已登记作品的首个 Session 也沿用作品保存的 Wiki。环境变化后，作品和 Session 保留各自保存的根目录，包括使用符号链接的 Notes 目录。缺失的已保存 Wiki 不会被重建。修改原生工作区或 preset 后，需要恢复绑定的 Wiki 和 Media Desk preset，才能再次从工作台打开。

新 Session 使用 DSH 默认模型；设置中的旧工作台模型覆盖会被移除。现有 Session 保留原生模型选择，原生模型变更作用于下一尚未准备的步骤。模型不可用时仍可完成关联；成稿会提示先选择可用的原生模型再重试。缺少原生服务、preset 或 Wiki 时会明确失败；现有关联保留供检查。继续现有会话时，保持相同的 DSH home 并恢复所需的 profile 组件。

<a id="notes-work-files"></a>
### Notes 作品文件

新作品使用 `notes/works/<标题>.md`，重名时加短身份编号。语言保存在文件元数据中，未知语言记为 `und`。「正文」格子直接读取和编辑已登记的 Markdown，尚未成稿时也可使用。点击「直接修改」，再点击「保存」；格子显示相对文件位置和内容版本。保存草稿或接受成稿文字时，选择其作为同一份当前正文。非当前草稿与固定 AI 原稿使用隐藏的 `notes/.media-desk/history/<work-id>/` 目录。稿件保留当前稿、本次制作的固定 AI 原稿和重新成稿前的上一稿；有效语言、其他体裁、被引用证据和未完成恢复继续保留。全局撤销已移除。相同的冻结快照复用文件，发布副本在接受后清理。

日常改稿由 Agent 先读取已登记文件，再用原生 `edit` 或 `write` 直接修改。`media_desk_validate` 只检查已保存文件的格式和登记身份，不修改文字、快照、索引、Store 或回执。下次工作台读取时导入有效文件变更并更新版本、历史和导航。直接编辑立即生效，停止或失败的轮次不会回滚文件，也不生成业务保存回执或工作台撤销条目。YAML 无效时须在文件中修复。成稿通过 `media_desk_complete` 验收实际保存字节，最终回复失败不撤回已接受正文；旧阶段候选仍可恢复。

链接登记后立即交给 llm-wiki 在绑定 Wiki 摄取来源，仅来源入库也可完成；失败保留链接与笔记供重试。已有收藏材料继续保留在 `notes/materials/*.md`。元数据记录来源、采集日期、稳定的外部身份、材料类型，以及正文是完整来源还是摘录。导入条目作为作品使用时，收藏来源与可编辑作品正文分别保留。只有创建自定义风格时明确选中的材料提供个人文风依据。自定义风格、写作规则和个人语气分别使用 `notes/preferences/styles/*.md`、`notes/preferences/rules/*.md` 与 `notes/preferences/voice.md`。内置风格预设仍随包提供。

Store 保存 Notes 引用、规则启用状态和结构化成稿元数据，不保存可编辑文字副本。读取和编辑投影 Notes 的当前字节。每次成稿记录当时启用的自定义风格、规则和个人语气的固定快照，之后的外部编辑不会改变该次尝试的输入。明确导出后，`media-desk-voice` skill 随当前启用的自定义风格与规则的已接受变更同步。待保存候选保留已接受偏好文字；停用或删除规则会从导出中移除该规则。

已有作品可点击「登记作品文件」，明确选择相对其 Notes 目录的 `works/*.md` 路径。已保存 Session 的 Wiki 优先于当前默认目录。文件头须使用表单显示的作品身份及所声明的语言：

```markdown
---
format: 1
kind: work
id: <work-id>
title: A work
createdAt: 2026-11-01T12:00:00Z
updatedAt: 2026-11-04T12:00:00Z
language: en
tags: []
sources: []
---

Editable Markdown body.
```

只有已登记的作品文件才由工作台管理。`notes/index.md` 接收此数据目录的导航块，保留无关正文、链接和笔记。修改标题不重命名文件。读取、编辑和模型文字接受前都会核对外部字节变化，即使 mtime 未变。打开的作品自动刷新。过期保存保留编辑框中的草稿；「取消修改并重新读取」返回最新文件。文件缺失、改名或无效时显示修复状态。「重新关联作品文件」只接受已拥有 Notes 的 `works` 目录中的普通文件，且作品身份和语言须相同；不会重建正文。

每个 Host 在初始化 Store、Settings 或 Notes 前，协作锁定规范化的数据目录及所有已保存或选中的 Notes 根目录。共享任一目录的另一个 Host 保持不可用且不初始化内容，其他插件仍可使用。正常停用插件时，先取消所属工作，等待写入和外部清理完成，再释放所有权。使用此布局前须停止旧版本，它们不参与这些锁。

点击工作台顶部的「恢复保存与迁移」，在备份验证后将旧作品、已保存语言版本、收藏材料和可编辑写作偏好迁入 Notes。迁移会从 Store 和 `settings.json` 删除这些可编辑文字；无关 Wiki 笔记保持不变。「作品语言」选择器在保留的版本之间切换。保存失败会保留候选；重试返回原接受回执，不重新生成。冲突核对可保留当前正文或采用保留的外部版本。稿件版本提供原稿与上一稿的正文恢复；旧版未完成撤销保存仍按原身份恢复。迁移、修复和离线回滚见 [Notes 恢复](GUIDE.zh.md#notes-recovery)。

<a id="development"></a>
## 开发

在父仓库的 `plugins/dsh-media-desk` 修改源码。使用冻结的 pnpm 锁文件安装依赖，检查语法、构建浏览器入口并运行 Host 测试：

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm run build
pnpm test
```

本地开发使用 `dsh plugin --profile media-desk-dev add "link:$PWD"` 安装已构建的检出，再重启开发进程并硬刷新浏览器。

上游源码使用 JavaScript。`typecheck` 检查 `src`、`scripts`、`test` 和 `skills` 中的 JavaScript 语法，构建解析浏览器 JSX；这些命令不提供静态类型检查。构建产物 `dist/client.js` 随 Git 提交，使远程安装无需生命周期构建；浏览器源码变化后必须重新生成。保留 npm 锁文件供上游工作流使用，父仓库使用 pnpm。

[原生运行时 fixture](test/fixtures/native-runtime.js)安装隔离的官方 Web profile，在临时 Wiki 上运行真实的 Loader、SessionController 和工具。模型适配器仅控制外部模型响应。[技能指令记录](test/fixtures/llm-wiki.instructions.json)标识固定的 `llm-wiki` 指令文件；不包含个人 Wiki 页面。

[Notes 存储测试](test/notes-storage.test.js)覆盖公开读取、编辑、登记、修复和已保存根目录绑定。[直接文件测试](test/native-file-edits.test.js)检查原生 read/edit/write、格式修复、工作台刷新及校验无写入。[恢复](test/notes-recovery.test.js)、[旧撤销恢复](test/notes-undo.test.js)和[迁移](test/notes-migration.test.js)检查保留的文件与回执。[所有权测试](test/write-ownership.test.js)使用独立进程和暂停的公开 Store 操作，检查竞争、写入排空及被终止持有者的恢复。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

[组合补丁](cordis.patch.yml)激活包的 Host 和专用创作 preset。[Host](src/host.js)鉴权 `/media-desk` 请求，通过[目录所有权](src/write-owner.js)串行执行编辑。[Notes](src/notes.js)在 [Store](src/store.js) 读取时投影已登记作品、材料和偏好；持久化行只保留引用与运行状态，不保存可编辑文字。[原生关联](src/native-sessions.js)保存控制器实际身份、Wiki／Notes 根目录、DSH home、preset 和初始模型。DSH 的 SessionController 管理运行中的 Agent；页面导航只改变客户端订阅。[浏览器入口](client/index.jsx)注册侧栏面板并打开已保存 Session。[Producer](src/produce.js)保留结构化策划案和固定偏好版本，通过已登记正文接受文字。

[保存记录](src/notes-writes.js)在发布前保留独立候选、已接受原版本及移出的编辑器文件。每次保存使用一份原子更新的日志，兼容只有 proposal 的旧记录。一次 Store 替换接受引用、回执及关联结构化数据，随后发送通知。[旧版逆向记录](src/notes-undo.js)只为未完成恢复保留，无引用的私有逆向文件随记录过期清理；[迁移](src/notes-migration.js)验证备份，并在 Wiki 外保留回滚证据。

</details>

<a id="further-exploration"></a>
## 进一步阅读

- [上游项目](https://github.com/woniuniuniu/dsh-media-desk)与[使用指南](GUIDE.zh.md)。
- [DSH Creative 工作区参考](https://github.com/winterhuan/dsh-creative/blob/develop/docs/developer/workspace.zh.md)说明子模块归属和 profile 操作。
- [MIT 许可](LICENSE)，包含上游版权声明。

<a id="model-experience"></a>
## 模型体验

### 原生创作上下文

#### 模型看到什么

原生会话通过[创作上下文](src/native-context.js)接收创作 persona、绑定的作品或全局身份及 Wiki 路径、本地指令、当前时间和普通 Session 历史。preset 提供文件、搜索、Shell、技能、网页、问答、批准和压缩能力。实际生效的 `llm-wiki` 技能读取选中的页面与带日期的来源，不注入整个 Wiki。主题综合提供事实；只有选中的作者样文提供个人文风。此 preset 不包含编码、插件管理、定时、目标和委派工作流。 单篇规则学习比较已保存正文、固定 AI 原稿与可选修改反馈；缺少修改总结不阻止比较。提案保留依据、适用范围、示例和相近规则引用供审阅；同文同范围的重复规则跳过。成稿读取冻结偏好，接受正文前要求逐条检查启用规则。Host 校验检查覆盖与字段，语义符合仍由写作助手判断。

#### Token 影响

共用 skill 入口常驻创作上下文，阶段仅加载制作或学习参考；其他参考按需读取。普通 Session 历史、加载的技能指令和选中文件内容会增加输入 Token。Wiki 研究加载相关查询指令与命中页面，不读取所有页面。

#### KV Cache 影响

原生会话使用 DSH 的模型适配器和缓存行为。Media Desk 不增加缓存配置，也不保证命中。

### 创作业务工具

#### 模型看到什么

`media_desk_produce` 在开始成稿时接受脚本／文章体裁和自动生图选择。Host 为本次尝试固定两项选择，并通过所属阶段返回。仅文字模式保留画面描述，供显式补画。 原生 Agent 通过[业务工具](src/native-context.js)读取有界作品、保留草稿引用、冻结写作偏好、选定材料和指标。日常文件编辑使用原生文件工具与只读 `media_desk_validate` 校验。业务操作须满足实际 Session 归属与当前 Notes 版本；选段也保留选择时版本。`media_desk_edit` 的 `revise_production` 操作须匹配当前尝试，修改选中的 Notes 正文或有界画面描述，并返回供 `media_desk_produce` 显式重画的目标。同一结果身份与相同参数返回已保存回执；不同参数报告冲突。新制作以保存文件的实际字节和回执完成；风格提炼与复盘保存 Wiki 文件，不自动启用偏好。旧结构化候选仍须匹配已持久成功的原生轮次。Host 图片任务消费已接受策划；生图工具仅接收图片提示词，不接收文字模型凭据。工作台助手通过 `media_desk_edit` 的 `add_metric`、`update_metric` 和 `delete_metric` 管理反馈。全局规则复盘先以 `kind: "work"` 且省略 `id`、传入 null 或空字符串调用 `media_desk_read` 列举作品，再使用返回的作品 ID 读取当前 Notes 和固定 AI 原稿引用。全局阶段的 `workId: null`；阶段和会话关联 ID 不代表作品。指标以 `itemId` 返回关联作品，未关联时为 null；未关联指标不能支持针对某件作品的结论。证据不足时可不提出规则；规则提案须由用户审阅。

#### Token 影响

较大读取返回完整对象 JSON 文字的分片及 `nextOffset`，连续分片可以还原对象。限制按分片字符计数，响应另加有界分页字段。研究与写作在保留的作品 Session 中连续执行，文件验收后调度选定图片。风格提炼使用明确选定的样文；规则仍为可审查提案。图片请求使用独立配置的后端。

#### KV Cache 影响

插件不管理 KV Cache。提供方可能复用重复提示词前缀，内容、日期、规则或模型选择变化可能减少前缀复用；不保证缓存命中。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

- 兼容范围固定为完整的 DSH `0.3.0-rc.2` Web profile。排期不向平台发布，整体成稿完成时仍可能存在失败图片，中断的稿件可在保留的作品对话中接续。使用同一 DSH home 的 profile 共享工作台数据和关联。
- 插件生成使用原生 Session；Agent 直接修改内容，npm CLI 只读取和校验。语法／构建检查和可控模型 fixture 不证明真实模型质量、付费图片服务可用性或订阅登录；本机验收记录说明实际模型与浏览器结果。
- 未发送附件保留在 DSH 浏览器运行时，硬刷新后需重新添加；刷新前可先发送。已发送附件历史与已保存文字草稿由 DSH 管理。
- 中断或失败的原生创建保留待建立状态。**重试建立关联**校验并绑定已记录的 Session，不发送输入或替换其历史。尚未记录 Session ID 时，使用**开始新对话**。通过 `/media-desk/sessions` 或 `<DSH_HOME>/media-desk/sessions.json` 检查保留的错误与身份。
- 迁移保留旧作品文字、草稿、固定 AI 原稿、已保存语言、收藏材料和可编辑写作偏好。已接受媒体使用 `notes/assets/<work-title>/`；敏感的提供方设置与原始指标仍位于 Notes 外。全局撤销已移除，旧版未完成撤销保存仍可恢复。任务候选须通过所属任务校验，重试保存才可接受。
- 协作锁仅覆盖同机本地 Host，普通编辑器不参与。保留的编辑器句柄可在接受后继续修改移出的文件；后续读取保留双方版本并报告冲突。Notes 发布与 Store 接受分步执行，使用恢复日志，不构成文件系统事务。DSH 可在五秒关闭超时后强制退出，即使启动器退出码为零，成稿也可能仍处于中断状态。

### 开发备注

无。
