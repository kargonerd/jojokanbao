# Codex Agent deployment

Codex Agent 运行时只部署在不含中国大陆的独立 EdgeOne Makers 项目。Reader 项目不再承载任何
Agent 中继，只提供 Web 静态文件与 Python 业务 API。

```text
reader.jojokanbao.cn                  agent-global.jojokanbao.cn
┌──────────────────────┐             ┌──────────────────────────┐
│ Web + Python API     │             │ Edge Middleware          │
│ IndexedDB Web history │ ── SSE ───▶ │ /ask  ◀─ 三端统一入口    │
│ JOJO/Supabase 登录   │             │  └─▶ /rag, /times Agents │
│                      │             │ /gateway/credentials     │
└──────────────────────┘             │ encrypted OAuth Store    │
                                     └──────────────────────────┘
```

- Web、Mobile 与 Desktop 统一请求国际 `/ask`（Times 随文解释为 `/ask/times`）。
- `/ask` 与 `/ask/times` 是**普通 Edge Function**，不是 Makers `agents` 路由。原因是
  `agents` 路由由平台前置校验：它要求 `Makers-Conversation-Id`，并对任何非 POST 请求返回
  400 `Invalid makers-conversation-id`。浏览器在带 `Authorization` 时必须先发 `OPTIONS`
  预检，而预检只能携带 `Access-Control-Request-*` 类元信息，永远无法满足该规则，因此
  浏览器无法直连 `/rag`。普通 Edge Function 没有这道平台门槛，可以自己应答 `OPTIONS`
  并返回 `204`，于是三端得以共享同一个 origin 与路径。
- `/ask` 入口只做流式透传：转发允许的请求头与请求体，把上游 `ReadableStream` 原样返回，
  不读取 Token 内容、不缓冲 SSE。转发目标是内部的 `/rag` 与 `/times`。
- **普通 Edge Function 里不能用 `Response.json()`**：该边缘运行时会在调用时抛错，请求以
  HTTP 545 `Error return from script` 失败，且与状态码无关。已在 preview 上实测确认：
  同一路由中 `Response.json()` 分支返回 545，而 `new Response(JSON.stringify(...))` 与
  纯文本 `new Response(...)` 分支都正常返回各自状态码。因此 `/ask` 的所有 JSON 响应
  由 `agent/src/edgeone/relay.ts` 里的 `json()` helper 手写构造。
  `agent/tests/ask-entry.test.ts` 有一条断言防止回归。
  注意这只适用于**边缘函数**运行时；Makers `agents` 运行时里的
  `agent/src/edgeone/handler.ts` 沿用 `Response.json()` 是正常的。
- 国际项目根部 `middleware.ts` 只匹配 `/rag` 与 `/times`（`/ask` 由 Edge Function 自行
  处理预检，不进 Middleware）。它先向 Supabase Auth 校验 Bearer Token，再用
  `context.next()` 在项目内部进入 Makers Agent，因此没有第二次 HTTP 转发或 Node Cloud
  Function 响应缓冲。
- `/rag` 与 `/times` 内部仍会再次校验 Supabase Token。Middleware 是低成本的前置拒绝，Agent
  鉴权才是执行模型前的最终边界。
- `/rag/health` 与 `/times/health` 不经过国际项目 Middleware，只报告模型配置状态、不执行模型；但它们是
  Makers `agents` 路由，平台仍要求带 `Makers-Conversation-Id` 头（6–36 位），否则返回 400。部署健康检查必须带上该头。
- `/gateway/credentials` 仍是平台通用的凭据管理 Cloud Function，不返回凭据。当前只
  注册 `agent/openai-codex` 和 `agent/antigravity`。两家使用独立加密命名空间。同一代
  凭据的常规 OAuth 刷新固定覆盖该代 Store message；管理员主动换登录时才追加更高代
  记录，读取始终选择最高代，避免旧请求在并发刷新后覆盖新登录。
- Web 历史按账号保存在 IndexedDB，浏览器不自动清理；Mobile 当前面板的最近对话保留在
  客户端内存。两端每轮都附带最近 20 条上下文，问答服务不读取或写入聊天 Store。
- 默认全馆提问时，Agent 先读取 `catalog.jox` 选最多 8 本候选书，再把这些书随附的
  `jojo-book-search/1` 下载到本次运行内存中检索，只下载命中的少量章节正文。只选中一个
  Item 时，Web 与 Mobile 会把 `manifestObject` 放进请求 scope，Agent 可直接书内查找。
  这条书籍问答链路不再依赖 ES；书籍未提供静态索引时先看目录再按章读取。

`pnpm prepare:agent-deploy` 会生成 `.edgeone/agent-deploy`，其中包括根目录
`middleware.ts`、Makers Agent、统一入口 Edge Function（`edge-functions/ask`）、凭据管理
Cloud Function 及工作区依赖。
`.github/workflows/deploy-agent-international.yml` 使用 EdgeOne CLI `1.6.26` 部署；这是
Makers Store 跨实例持久化所需的最低版本。Preview 只验证
`/gateway/credentials` 路由，Production 才通过自定义域名检查 `/rag/health`。

## 项目环境变量

国际 Agent 项目可覆盖统一入口的转发目标；未配置时使用代码中的生产默认值：

```dotenv
JOJO_AGENT_ASK_URL=https://agent-global.jojokanbao.cn/rag
JOJO_AGENT_TIMES_URL=https://agent-global.jojokanbao.cn/times
```

Reader 项目不再需要配置 Agent 地址（旧 `JOJO_AGENT_URL` / `JOJO_TIMES_AGENT_URL` 已废弃）。

国际 Agent 项目配置：

```dotenv
VITE_SUPABASE_URL=https://PROJECT.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=...
JOJO_AUTH_TIMEOUT_SECONDS=5
JOJO_AGENT_PROVIDER=antigravity
JOJO_AGENT_MODEL=gemini-3.5-flash-lite

JOJO_CREDENTIAL_ENCRYPTION_KEY=<32-byte random key encoded as base64>
SUPABASE_SECRET_KEY=<Supabase secret key, service_role equivalent>

POSTHOG_PROJECT_TOKEN=<PostHog 公开项目 Token>
POSTHOG_API_HOST=https://us.i.posthog.com
```

生产环境当前使用 `antigravity` / `gemini-3.5-flash-lite`。代码默认 provider 为 `openai-codex`
（`gpt-5.6-luna`，推理强度 `low`），未设置环境变量时生效。

切换到 Codex 时，在国际 Agent 的 EdgeOne Makers 项目环境变量中设置：

```dotenv
JOJO_AGENT_PROVIDER=openai-codex
JOJO_AGENT_MODEL=gpt-5.6-luna
```

`JOJO_AGENT_MODEL` 留空也会选择该 provider 的默认模型。修改后重新部署国际 Agent；
Reader/Web/Mobile 不单独配置模型。本地开发则在根目录 `.env.local` 修改并重启 `pnpm dev:agent`。
Antigravity 凭据先运行 `pnpm --filter @jojo/agent auth:antigravity`，再在管理台 `/agent` 页面选择
Antigravity 并点「更新 Agent 凭据」上传；上传本身不切换运行 provider。
部署端自动刷新过期 access token 并回写加密 Store。Google 未轮换 refresh token 时保留原值。
Antigravity 使用固定版本 `pi-antigravity@0.7.2` 及仓库补丁；生成包携带同一补丁和可选 peer
配置。JOJO 本地登录入口和 `auth.json` 不包含在部署源码中。
国际 Agent 的 `edgeone.json` 显式指定 pnpm 安装命令：Makers 默认的 `npm install`
不会应用 `pnpm.patchedDependencies`。部署包现场生成且没有锁文件，所以安装时显式关闭 frozen lockfile。

## AI 使用限额

所有需要模型生成的 Agent 请求共享账号限额：同时 1 条、滚动一分钟 3 次、
北京时间每天 100 次。单次执行最多 300 秒。缓存读取不经过 Agent，不扣生成次数。
开始处理的请求计数；取消或失败不退次数，以免反复启动模型绕过限制。被限额拦截
的请求不计数，返回 HTTP 429、明确的中文原因和 `Retry-After`，不会初始化模型。

计数与运行租约保存在 Supabase `private.agent_usage_state`，通过账号行锁在不同
Agent 实例之间串行准入；不同设备和会话也共享同一个账号额度。停止、完成、异常
均释放对应请求的租约。执行超时会取消模型，租约额外留 30 秒清理宽限，进程崩溃
后也不会永久锁住账号。状态仅存计数和时间，不保存问题或回答，注销账号时自动删除。

部署时应用仓库数据库迁移，并按 [PostHog 配置指南](../../docs/posthog.md#部署与初始化)
设置 Agent 运行环境的 `POSTHOG_PROJECT_TOKEN` 与 `POSTHOG_API_HOST`。Agent 使用
`SUPABASE_SECRET_KEY`（service_role 等级）调用配额 RPC，这两个 RPC 只授予 `service_role`。
配额服务不可用时拒绝开始新生成。
`/rag/health` 只检查模型配置，发布后还必须验证实际认证请求和配额 RPC。

管理员在 PostHog 的 `ai_usage_limits_config` 调整参数：
`requestsPerMinute`（1–60）、`requestsPerDay`（1–10000）、`maxRunSeconds`（30–600）。
三项都必须是整数并完整提供。Agent 使用 Node SDK 读取并校验，在进程内缓存有效快照；
有缓存时立即使用，每 5 分钟由下一次请求触发后台刷新。冷启动没有有效配置时拒绝生成。
参数修改和回滚在 PostHog 完成，下一次成功刷新后的新请求使用新值。
账号计数与租约独立保存，参数调整和回滚保留用量。监控账号遵循同一规则，
每 30 分钟一次的日常探测约 48 次/天。

## Trace

JOJO 使用的 Pi Agent 不在 Makers 自动适配框架列表中，因此 Handler 会通过
`context.tracer.span()` 手动创建 `jojo.rag_agent` 或 `jojo.times_agent`，并为每次馆藏工具调用创建
`jojo.tool.*` 子 span。云端控制台只汇总已经部署到该 Makers 项目的真实 `/rag`
请求；`pnpm dev:rag-agent` 的本地请求不会出现在云端控制台。若使用
`edgeone makers dev`，本地 Trace 在 `http://localhost:8088/agent-metrics` 查看。

AI 可用性监控账号可附带出口诊断：通过管理员控制的
`app_metadata.account_purpose = 'ai_availability_monitor'` 启用，在同一次模型请求的
Agent 进程内并行查询两个固定的 IP 服务，最多等待 3 秒。Trace 中的
`agent.egress.*` 与 `agent.process_id` 可关联成功和失败请求；普通用户不执行诊断。
启用步骤、输出字段和判读边界见 [AI 监控说明](../../tools/ai-healthcheck/README.md#egress-diagnostics)。

`JOJO_CREDENTIAL_ENCRYPTION_KEY` 用于把平台托管凭据以 AES-256-GCM 形式写入
Makers 内置 Store。Agent 的 `context.store` 与 Cloud Function 的
`context.agent.store` 访问同一份数据。`/gateway/credentials` 由 JOJO 管理员登录态鉴权：
Agent 用 `VITE_SUPABASE_URL` / `VITE_SUPABASE_PUBLISHABLE_KEY` 校验 Supabase JWT，并要求
`app_metadata.jojo_roles` 含 `admin`，否则返回 403。凭据和密钥都不发送给浏览器。

PowerShell 生成加密密钥：

```powershell
$encryptionBytes = [Security.Cryptography.RandomNumberGenerator]::GetBytes(32)
[Convert]::ToBase64String($encryptionBytes)
```

`SUPABASE_SECRET_KEY` 不是自定义随机值，直接取 Supabase 项目设置里的 secret key
（管理 API 的 `GET /v1/projects/{ref}/api-keys?reveal=true`，`type=secret` 那一项）。
Python API 与 Agent 使用同一个值。

Agent 另可配置 `SUPABASE_JWT_SECRET`（Dashboard → Auth → JWT Settings 的 legacy
secret）：配置后 `authorize` 本地验证 Supabase JWT（HS256，校验 iss/aud/exp），不再
每个请求调用 `/auth/v1/user`；`isAdmin` 与可用性监控标志取自 token 签发时的
`app_metadata` 快照，撤销最迟在下一次 token 刷新生效。未配置时保持原有的远程
验证行为。

## 发布顺序

1. 部署国际 Agent、Reader 和 Mobile。
2. 验证首个 `text_delta` 能在回答结束前到达。
3. 验证 Web 刷新后可从 IndexedDB 恢复历史，并继续携带上下文提问。

旧 `/gateway/ask` Reader 中继、旧国际 `/gateway/ask` 入口和旧 Mobile 兼容分支已移除，不再保留。`/rag` 与 `/times` 仅作为 `agents` 路由内部使用，外部客户端一律走 `/ask`。

代码契约：`/rag`、`/times` 在平台层面无法阻断公网直连（`agents/` 目录即公网会话入口），
安全边界来自 Supabase Bearer Token 校验（Middleware + Agent 双重校验），无 token 一律 401。
外部客户端统一走 `/ask` 是代码契约约定，不是网络层隔离。

## 初始化 Codex OAuth

先在本机登录：

```powershell
pnpm --filter @jojo/agent auth:codex
```

部署国际项目后，在管理台把本地凭证通过受保护接口写入加密 Store：

```powershell
pnpm dev:admin
# 打开 http://127.0.0.1:4174/agent
```

`@jojo/agent` 没有凭据上传 CLI，管理台 `/agent` 页面是唯一上传入口。两点前置条件：
账号需要带 `agent` 权限的 JOJO 管理员角色，`.env` 需要配置 `JOJO_CREDENTIAL_SERVICE_URL`
指向已部署的 Agent（例如 `https://agent-global.jojokanbao.cn`）。进入页面后选择
`OAuth Provider`，点「更新 Agent 凭据」并确认。浏览器不读取 OAuth 明文，凭据只在本机
服务和部署端之间传输。

上传不是把本地 OAuth 文件原样复制到 Store：部署端会在持久化前先刷新一次凭据，将新生成的
rotating refresh token 写入加密 Store，并由部署端接管该 token。上传成功后，本地
`agent/auth.json` 中的 refresh token 已被消费，不能再用于本地 Agent。若还要继续本地调试，
必须再次执行 `pnpm --filter @jojo/agent auth:codex`，建立与部署端相互独立的本地登录；
不要再上传这份本地凭据，除非有意替换部署端凭据。

如果上传或 Agent 请求报告 `refresh_token_reused`，不要反复重试旧 `agent/auth.json`。
先重新登录，再回管理台 `/agent` 页面重新上传：

```powershell
pnpm --filter @jojo/agent auth:codex
pnpm dev:admin
```

上传成功后，部署端已经拥有新 token；如仍需本地运行 Agent，再执行一次
`pnpm --filter @jojo/agent auth:codex`，取得仅供本地使用的独立凭据。

上传体不经过环境变量，因此不受 Makers 单个环境变量 500 字节限制。一次上传只写入所选
provider 的 OAuth 项，不上传 Pi 文件里的其他 Provider 凭据。

## 调用

三端统一调用国际入口：

```http
POST /ask
Authorization: Bearer <supabase-access-token>
Content-Type: application/json
Makers-Conversation-Id: conv_a1b2c3d4

{"message":"继续解释","history":[{"role":"user","content":"上一问"},{"role":"assistant","content":"上一答"}],"scope":{"datasetIds":["book-a"],"itemIds":["book-a:item-a"],"manifestObjects":["content/books/book-a/items/item-a/manifest.jox"]}}
```

Times 随文解释使用同一契约，只需把路径换成 `/ask/times`。`/ask` 将请求流式转发到内部
`/rag`（或 `/times`），三端不再有各自的转发分支。
`Makers-Conversation-Id` 必须是客户端生成并持续复用的 6–36 位 URL-safe 会话 ID。
SSE 的 `usage` 与 `done` 事件均包含 token 数和 Pi 提供的美元成本估算。
`tool_end` 事件只携带精简引用位置，不把整段工具结果塞进 SSE；Web 将最终助手消息和
同一组引用写入 IndexedDB。服务端不提供聊天历史的列表、恢复或删除接口。

可选预算：

```dotenv
JOJO_AGENT_MAX_TURNS=8
JOJO_AGENT_MAX_TOOL_CALLS=20
JOJO_AGENT_SYSTEM_PROMPT=你是 JOJO 看报助手。
```

生产环境当前使用 Antigravity（Gemini）；Codex 订阅模式仍可用于本地或低并发验证。其他模型
后续通过 Makers Models 统一网关接入，不在 JOJO 中直接保存厂商 API Key。
