# 插件执行适配

插件兼容执行层随 Media Desk 包提供 `scripts/media-desk.mjs`，复用 Store、Notes、Settings、MediaFiles 和保存回执。技能目录中的 `scripts/media-desk.mjs` 与 npm 命令只提供读取和校验；业务操作使用包根目录下的执行适配。需要 Node >=20.12（包 `engines` 声明 `>=20`，推荐 22.19+）与已安装依赖的包。无需启动 DSH 服务即可 standalone 执行；同一个 data home 与 Wiki 的插件启动后直接读回。

```sh
node /absolute/media-desk-package/scripts/media-desk.mjs read --mode standalone --home /absolute/dsh-home --wiki /absolute/wiki --input /absolute/read.json
node /absolute/media-desk-package/scripts/media-desk.mjs commit --mode plugin --input /absolute/commit.json --login-log /absolute/live.log
```

默认 home 为 DSH_HOME 或 ~/.dsh，Wiki 为 WIKI_PATH 或 ~/wiki。本机日常 plugin 使用 web profile；macOS/Linux 自动发现会先读取 `$DSH_HOME/services/config.json` 中已安装 Media Desk 的日常 profile（如 web 对应 3080 与 `logs/dsh-web.log`），没有统一配置时再回退旧的 `installations/dsh-media/.artifacts/dsh-media-*.log`（3085）。也可用 `--profile` 选择已安装 profile，或显式传 URL 和日志。认证从指定实时日志或 MEDIA_DESK_LOGIN_URL 读取，令牌不写入输出。auto 在可认证 Host 上运行；显式 home 选择离线数据，不自动切去另一 profile。旧发布包不含 skill 接口时报版本缺口，不绕开校验。

所有输入是 JSON 对象。`expectedContent` 统一传作品版本映射 `{"<workId>":{"revision":<整数>,"sha256":"<64位小写十六进制>"}}`，从 read 结果（`expectedContent` 或 `current.registeredVersion`）取得；修改文件并校验后重新读取，传新的版本，不能只传裸 sha256 字符串。大结果保存到私有 resultFile；需要完整对象时读取该文件。--out 必须为尚未存在的路径。

| action | input |
|---|---|
| read | {kind:"works"}；{kind:"work",id}；kind 也可 preferences、metrics、people、requests |
| ops | {operations:[{op:...,id,...}],expectedContent:{[id]:{revision,sha256}},expectedPreferences?:{"style:<id>"或"rule:<id>":{revision,sha256}},resultId?,label?} |
| begin | {id,requestId,format:"article"或"script",withImages?}，返回 request 与冻结 preferences；使用外置 image-generation 并由 asset 关联图片时必须显式传 withImages:false，避免 plugin 模式 Host 自动发起重复付费生图并导致 asset 409 冲突 |
| commit | {source:"file",requestId,expectedContent:{[id]:{revision,sha256}},plan:{...},result:{sources,ruleChecks}}；先直接编辑已登记 Notes 文件 -> validate -> 重新读取并用新 expectedContent 提交；旧 JSON 正文提交仅兼容既有调用 |
| rules | {result:{rules:[{name,rule,evidence,scope,before?,after?,relatedRuleId?}]},learningSource?,resultId?}；每个提案 name/rule/evidence/scope 必填非空，before/after 必须成对出现，relatedRuleId 必须指向已有非示例规则；最多 24 条；也可传 {ruleFiles:[{id,sha256}],pendingReview?} 引用已写入并校验的提案文件，两者不混用 |
| style | {result:{name,summary,tone,sentences,opening,structure,logic,story,flow,words,avoid,samples,sources?},sourceUrls?,sampleMaterial?,resultId?}；name 与 summary 必填非空，其余文本字段截断到限制，words/avoid/samples 为字符串数组；sources 每项需 title/reference/date/limitations 及可选 http(s) url |
| cancel | {requestId}，取消尚未接受的独立制作请求 |
| upload | {file:"绝对路径"}，返回 media.src 与 kind |
| asset | {id,target:"cover"或"image:0"或"shot:0",file:"本地图像",expectedContent,renderId?} |
| redraw | {id,target}，使用已配置图片服务；离线不调用仅在 Host 注册的订阅工具 |
| revise | {id,revision:{coverText,cover,images,shots,article?,edits?},expectedContent,resultId?}，画面序号 1 起 |
| export | {id,directory?,expectedContent} |
| settings | {} 读取公开配置；{patch:{voice?,image?,imageCount?,shotCount?,generateImages?,language?,exportDir?}} 更新 |
| insights / recovery | {} |
| validate | {id} |
| manuscript | {id,version:"original"或"previous",restore?,expectedContent?}，恢复前读取当前版本 |
| retry | {kind:"notes"或"media",id} |
| version / resolve | {id?,workId?,relativePath?,sha256?,choice?}，按 recovery 返回的身份与版本填写 |
| register | {id,language,relativePath} |
| language | {id,language,expectedContent} |
| migrate | {}，沿用备份与回执机制 |
| voice-export | {home:"导出技能的配置根目录"} |
| api | **仅 plugin 模式**：{path:"sessions"或其他现有 Host 路由,body?}，body 缺省 GET，否则 POST |

ops 支持现有 add/update/delete_item、save_draft、update_production、schedule_item、set_status、set_format、add/update/delete_person、add/update/delete_angle、add/update/delete_style、set_style、add/update/delete_skill、add_metric、update_metric、delete_metric、add/update/delete_account 与 clear_samples。`set_format` 的 `format` 为 `article` 或 `script`；`set_style` 的 `id` 可为风格 ID、`skill:<name>` 或 `null`。不要用原生专属 revise_production 操作；使用 revise。

现有 Host 路由还提供 sessions/open、sessions/retry、chat/clear、produce（原生生产）、produce/cancel、produce/regen、produce/save、produce/reveal、native/retry、media/retry、notes/register、notes/relink、notes/language、notes/version、notes/resolve、notes/retry、notes/migrate、notes/migrations、notes/saves、media/saves、settings/test、style/extract、skills/export。Wiki 选题可用 GET wiki/overview、wiki/search 和 POST wiki/preview、wiki/work、wiki/attach、wiki/bundle、wiki/promote、wiki/outline、wiki/blog-entry。发起文字或生图任务前先核对用户本次授权。

### 反馈与复盘

工作台助手用 `media_desk_read({kind:"work"})` 列出作品，用 `media_desk_read({kind:"metrics"})` 核对已有记录。通过 `media_desk_edit` 的 `operations` 传入序列化操作数组。新增反馈用 `add_metric`，必填 `platform`，其他字段见 [复盘参考](review.md)。更正或删除用 `update_metric` 或 `delete_metric`，传反馈记录的 `id`。作品身份是 `itemId`。

| Host 路由 | 请求与结果 |
|---|---|
| `GET wiki/review-hub` | 读取专题覆盖、未使用的争议页和最多 200 份复盘摘要，截取时返回 `reviewsTruncated` |
| `POST wiki/review-file` | 传 `{path}` 预览 `notes/reviews/` 下的 Markdown，返回 `updatedAt`、`text` 与 `truncated` |
| `POST wiki/review-action` | 传 `{path,updatedAt,action}`。`wiki` 请求只读核对并等待确认，`ideas` 请求创建关联来源的灵感卡 |
| `POST wiki/ingest-feedback` | 传 `{text,workId?}`，请工作台助手核对并记录反馈，单次最多 20000 字 |
| `POST skills/learn` | 单篇传 `{workId,expectedContent,feedback?}`，使用当前作品版本和可选修改总结。阶段复盘传 `{scope:"periodic"}` |

助手请求返回后，在会话中核对实际保存的报告、反馈或灵感卡。

## Notes 格式与互通

当前作品位于 notes/works/<标题>.md，frontmatter 保留 format:1、kind:work、id、title、createdAt、updatedAt、language、tags、sources；材料在 materials，风格和规则在 preferences，固定原稿在 .media-desk/history。通过共用内核保存，插件业务引用、媒体登记、历史与索引同时更新，不需要手动扫描或导入。

同一 home 的插件直接续用；迁往另一个 home 时使用现有备份/迁移流程，不能只复制 Markdown 后宣称人物、排期、规则状态和媒体引用都已迁移。独立模式与 plugin 模式只有执行载体不同，作品数据格式相同。

全局 undo 与旧 capture 抓取已退役，旧请求返回明确错误。摄取使用 llm-wiki；正文恢复使用 manuscript。
