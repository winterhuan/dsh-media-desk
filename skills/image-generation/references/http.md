# HTTP 图片执行

使用用户已选定的 OpenAI-compatible Images、百炼同步或万相异步生图服务。全局 skill 不借用某篇文章的正文、规则或作品存储；调用方传入渠道配置和画面要求。当前通用脚本支持文字生成图片；编辑或参考图请求交给实际支持该能力的内置、Lupi 或其他所选渠道，不能将参考图忽略后宣称编辑成功。

## 独立运行

默认读取用户级 `~/.config/image-generation/.env` 的 `IMAGE_URL` 与 `IMAGE_API_KEY`；设置 XDG_CONFIG_HOME 时使用 `<XDG_CONFIG_HOME>/image-generation/.env`。当前目录 `.env` 或 `--dotenv` 指定文件覆盖全局值，已导出的同名环境变量优先。安全约束：非显式 `--dotenv` 的本地 `.env` 如果只提供 `IMAGE_URL`、而该 `.env` 与导出环境都没有 `IMAGE_API_KEY`，脚本直接拒绝执行，避免把项目地址与全局密钥配对外泄；在同一个 `.env` 中同时提供 `IMAGE_URL` 和 `IMAGE_API_KEY` 可以正常覆盖全局，显式 `--dotenv` 视为用户授权。`IMAGE_URL` 可填服务根地址（如 `https://images.example/v1`）或完整的 `/images/generations` 地址，脚本只追加一次路径。默认模型为 `gpt-image-2`，`IMAGE_MODEL` 可选，`--model` 优先于配置模型；`IMAGE_SIZE`/`--size`、`IMAGE_QUALITY`/`--quality`、`IMAGE_PROTOCOL`/`--protocol` 分别指定尺寸、质量和协议，命令行选项优先于配置与环境。

```dotenv
IMAGE_URL=https://images.example/v1
IMAGE_API_KEY=<private-key>
# Optional
IMAGE_MODEL=gpt-image-2
IMAGE_SIZE=1024x1024
IMAGE_QUALITY=high
IMAGE_PROTOCOL=openai
```

```sh
node /absolute/image-generation/scripts/generate.mjs --help
node /absolute/image-generation/scripts/generate.mjs --prompt-file /absolute/prompt.txt --out /absolute/new-image-result
node /absolute/image-generation/scripts/generate.mjs --dotenv /absolute/project/.env --model gpt-image-2 --size 1536x1024 --quality high --protocol openai --prompt-file /absolute/prompt.txt --out /absolute/other-image-result
```

全局文件使任意工作目录都可直接执行；需要另一份配置时显式传入 `--dotenv`，指定文件缺失即报错。当前目录没有 `.env` 时使用全局文件与已导出的环境变量；缺少地址或密钥则在请求前报错，不切换到内置生图。脚本解析 `.env`，不执行其中内容，也不修改该文件。

现有私有 JSON 配置可显式用 `--config /absolute/private-config.json` 指定；不再默认读取 `~/.config/image-generation/config.json`。显式配置只覆盖它实际给出的字段：未写 `baseUrl` 时仍使用 `IMAGE_URL`，未写 `apiKey`/`apiKeyEnv` 时仍回退 `IMAGE_API_KEY`；可包含 protocol（openai、bailian 或 wan，默认 openai）、model、size、quality、extra。密钥来自 apiKeyEnv 指定的环境变量（默认 `IMAGE_GENERATION_API_KEY`）或私有 apiKey。extra 是服务要求的 JSON 字符串，写入回执前即校验为 JSON 对象；size 和 quality 使用服务支持的值。环境文件与私有配置保持私有权限；实际密钥不写进提示词、回执或日志。

out 必须是尚未存在的目录，其父目录需已存在。目录中包含实际图片扩展名的 image 文件和 receipt.json。再次使用同一个目录会在请求前拒绝，不覆盖结果。回执记录请求身份、提示词哈希、模型、协议、尺寸、质量、脱敏 endpoint、已保存图片哈希、服务返回的 revisedPrompt 与万相 taskId，以及 prepared/uncertain/save-failed/saved/interrupted 状态；SIGINT/SIGTERM 会把未完成的回执标为 interrupted。图片已写入磁盘后即使仅更新 receipt.json 失败，也会报告图片已保存和回执错误，不会把图片说成未保存。回执本身不等于图片已生成或通过视觉检查。失败后读取回执和现有图像，与服务核对；不通过换目录掩盖尚未确定的请求结果。

## 嵌入宿主

`http.mjs` 的 generateImage(image, prompt, {signal,fetchImpl?,translate?,pollIntervalMs?,onTask?}) 返回 {buffer,ext,revisedPrompt?,taskId?}；imageBuffer 校验接受的图片字节，imageUrlCandidates 处理网关返回的路径。配置明确指定的接口及同源下载允许本地服务；其他下载地址执行公网检查（含 IPv6 私网、链路本地、组播与 IPv4 兼容/NAT64 地址）。下载使用手动逐跳重定向（最多 5 跳），每一跳重新校验公网地址，跨源不携带 Authorization；响应体流式读取，超过 40MB 立即中止。下载网络/5xx 在下载阶段最多退避重试 2 次，不重跑生图请求；万相提交拿到 taskId 立即回调 onTask，轮询遇 429 降频退避，提交后的任何失败标记 noResubmit 防止再次提交付费任务。HTTP 错误保留 error.status（百炼 Throttling.* 记为 429），generateImage 最终错误保留 status、retryable、permanent 与 noResubmit，供上层区分限流和永久失败。

`dsh-tool.mjs` 的 imageTool(ctx) 只发现公共注册；generateToolImage(ctx,image,prompt,{signal,home,translate?}) 使用宿主执行器及私有订阅目录，返回相同的字节结构。默认只允许 `<DSH_HOME>/plugins/subscriptions/images`，可用 `IMAGE_TOOL_ALLOWED_DIRS`（按平台路径分隔符分隔）追加允许目录；DSH_HOME 为空字符串时回退 `~/.dsh`。纯 Code Mode 执行器无法直接执行根图片工具时明确失败；宿主仍负责问题、批准和账号限制。适配器不创建聊天会话或业务作品。

Media Desk 将已有图片设置作为调用配置传入这两个执行器，保留当前选定的渠道和私有凭据位置。全局技能可以使用自己的独立配置，调用本身不迁移或覆盖其他应用设置。
