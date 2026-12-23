# JOJO Web

`@jojo/web` 是部署到 `reader.jojokanbao.cn` 的统一 Web 客户端。应用外壳、首页、资料库分别位于 `src/shell`、`src/home`、`src/library`；Archive、Account、RAG、JOJO Times 分别位于 `src/archive`、`src/account`、`src/rag`、`src/times`，由统一应用外壳组织路由。

## 路由与发布

生产、预览和本地开发使用统一的首页、资料库、账号和阅读界面。`/archive` 跳转资料库，`/legacy/*` 返回首页，报刊阅读入口提供深链接访问。Beta 与 stable 通过发布渠道区分。

旧 Reader 地址（例如 `/rmrb/19761009#page-5`）以及短暂使用过的 `/reader/*` 前缀会迁移到 `/archive/*`，并保留查询参数和锚点。静态托管必须将未知路径回退到 `index.html`，否则深链接会返回 404。

首页“找书”只搜索已发布书籍的书名，在浏览器端完成模糊匹配并展示候选书目，由读者选择后打开；正文检索由 `/search` 提供，首次提交前可选择报刊或书籍。目录加载失败时可就地重试，搜索更新期间保留上次结果并显示局部加载状态。登录读者可从资料库加入“我的书架”，书架保存在账号的服务端数据中；继续阅读记录在本地保存，并在登录后按账号同步到 Web、桌面端和移动端。未登录点击加入书架会前往账号登录并带上 `returnTo`。资料库顶层直接展示报刊与书籍封面，不提供重复的标题、日期和二次搜索工具栏。

## 桌面安装与在线阅读

`/download` 提供 `iPhone / iPad` 的主屏幕应用安装入口，点击“添加到主屏幕”后进入独立的
`/download/iphone` 页面查看 Safari 安装说明（自动区分 iPhone 底部与 iPad 右上角分享入口，并在微信等内置浏览器中提示跳转 Safari 及复制网址），可返回下载页。Android 卡片只提供原生安装包。
安装后以独立窗口（Standalone）打开，启动地址为 `/`，继续遵循账号权限。

应用清单位于 `public/manifest.webmanifest`，图标由
`public/brand/jojo-kanbao-mark.svg` 导出：保留猫咪与报纸，将圆形底色扩展为铺满画布的
不透明酒红色背景，不预先裁圆角，避免系统裁切后出现白边。Apple touch icon 为
`app-icon-180.png`，普通图标为 192px / 512px；512px maskable 图标将图案缩至
410px 居中，背景仍铺满画布，保留系统裁切安全区。更换图片时同步更新资源文件名；
已安装的旧图标需删除后从 Safari 重新添加。
入口保留默认视口安全区与非透明状态栏，不启用 `viewport-fit=cover`；书籍阅读器根据纸色与夜间主题动态同步 `meta[name="theme-color"]`，听读播放器通过 `MediaSession` 接入系统锁屏与控制中心。
Archive、检索与聊天外壳使用动态视口高度，兼容浏览器工具栏变化、软键盘和独立窗口。

已添加到主屏幕的独立窗口（Standalone）自动注册 `/sw.js` 缓存应用外壳静态资源，并与 Desktop 一样启用书架整本书离线下载（通过 IndexedDB 与持久化存储配额保存）；普通浏览器标签页不启用离线下载，也不注册 Service Worker。
登录同一账号后可同步 Safari、其他浏览器和原生客户端的阅读记录；
账号可在独立窗口内重新登录。正式版与 Beta 使用各自来源的清单与启动地址。

发布沿用现有 Web 构建与 EdgeOne 流程，`public/` 下的清单、图标以及构建生成的 `sw.js` 会进入部署产物。
`pnpm --filter @jojo/web verify:build` 同时检查清单引用、PNG 尺寸与 `sw.js` 入口预缓存列表。
发布前应在真机验证桌面添加、冷启动、断网打开书架、登录回跳、阅读与搜索、锁屏听书、返回、横竖屏和键盘遮挡；
Desktop、Mobile 和主屏幕独立窗口可在书架下载整本书，完整下载后可离线阅读；当前不提供系统推送。

## 本地运行

在仓库根目录 `.env` 配置共享变量；仅需覆盖当前机器的值时使用
优先级更高的 `.env.local`：

```dotenv
VITE_SUPABASE_URL=
VITE_SUPABASE_PUBLISHABLE_KEY=
```

Git worktree 自己没有 `.env` 时，Web、Desktop 和本地 Agent 会自动读取主工作区的 `.env` 和 `.env.local`；
当前 worktree 若存在自己的环境文件，则优先使用自己的配置。真实值不会写入或提交到功能分支。

本地全文检索通过 Vite 的 `/search-api` 同源代理访问现有搜索服务，支持任意开发端口，
不需要另行启动搜索后端。Web 与 Desktop 共用此开发代理；生产构建仍使用原来的搜索服务地址。

报刊、书籍、RAG 馆藏与 Times 都通过 `VITE_CONTENT_CDN_BASE` 读取 B2 CDN 已发布的
Jox 内容，不为不同模块配置额外的内容源。Agent 请求直连国际 Agent 的统一入口
`https://agent-global.jojokanbao.cn/ask`（Times 为 `/ask/times`），与 Mobile、Desktop
共用同一路径；该入口自带 CORS 与 `OPTIONS` 预检应答，可以覆盖默认值，见
`VITE_AGENT_API_BASE`。Reader 自家 API（语音、注册授权）留在 Web 自身 origin，可用
`VITE_READER_API_BASE` 覆盖。AI 与时事入口仍只向已登录读者显示；账号、Agent 和划线评论等
写操作继续校验 Supabase access token。
历史记录按登录账号保存在浏览器 IndexedDB，不设置自动过期。每轮请求只携带最近 20
条用户/助手消息，国际问答服务不保存聊天历史。以后云同步只需同步同一套会话、消息和
引用结构。单本提问
优先使用书籍随附的静态搜索索引，回答引用可直接跳转到 Reader 章节和原文。AI 首页默认直接在
所有 `catalog.jox` 中显式标记 `aiEnabled: true` 的书籍里提问；选择一本或多本书籍只是
可选的范围收窄。字段缺失或为 `false` 的报刊、杂志和 JOJO 时事不会出现在 AI 资料列表中。

## 划线评论

书籍阅读器和新闻正文共用 `src/annotations/`。登录读者按内容可见性与数据权限
读取划线、发表评论、回复其他读者或举报评论。
该组件面向可选取的正文，报刊 PDF 使用自身阅读器。
后端契约由 Supabase 的批注表、RLS 和 RPC 提供。

`202609120002_annotation_comment_likes.sql` 为公开想法及回复增加点赞／取消点赞，
服务端按点赞数降序、发表时间升序、评论 ID 排序；前端操作后保持同样顺序。
每个账号对每条评论最多一个赞，重复请求不累加；私密想法和已隐藏内容不能点赞。
迁移需先于客户端发布，Web 和 Desktop 共用此实现。

同一迁移还提供通用站内通知表和用户 RPC。回复评论会通知被回复者，直接评论划线会
通知划线作者；自己触发的事件不会给自己发通知。登录读者可从页头进入
`/notifications`。同一账号共用前台 5 分钟刷新，后台暂停，返回前台时刷新并对
30 秒内的重复事件去重。打开的信箱复用这次刷新同步列表，即使未读数量没有变化；
其他页面只查询未读数。当前不包含邮件或系统推送。

“本页标为已读”只提交当前已显示的未读消息 ID，每批最多 100 条，避免将刷新后
新到的消息一起标读。需要先应用 `202609080005_explicit_notification_read_batch.sql`；
它保留旧客户端接口，不新建通知表，也不授予读者直接更新表的权限。

然后运行：

```bash
pnpm dev:reader-search
pnpm dev:agent
pnpm --filter @jojo/web dev
```

本地 Agent 默认监听 `127.0.0.1:8789`，读取本机 Codex OAuth。Web 对话保存在浏览器
IndexedDB，因此重启本地 Agent 不会清空历史。本地调试时在 `.env.local` 里设置
`VITE_AGENT_API_BASE=http://127.0.0.1:8080` 与
`JOJO_AGENT_URL=http://127.0.0.1:8789/rag`：Vite 会把发往 `/ask` 的请求代理到本地 Agent，
并重写到内部 `/rag`。正式环境不使用这套进程内聊天存储；国际 EdgeOne Makers Agent 只负责
流式回答，Web 历史仍留在用户浏览器。

书架、共享批注、听读是登录后可用的常规功能，访问权限由服务端校验。小型运行配置统一见 [PostHog 接入](../../docs/posthog.md)。

其他未完成模块默认不可路由、不会显示在导航中，但源码仍会随项目进行类型检查和单元测试。账号模块需要配置根目录 `.env.example` 列出的 Supabase 浏览器端公开值。

RAG 与 JOJO Times 的旧管理页面源码暂时保留用于迁移对照，但不注册路由。它们必须先接入统一账号的权限模型，才能在后续变更中开放。

## 账号中心

首页与 Archive 导航始终提供登录入口。未登录读者在 `/account` 看到登录与邀请注册；
邮箱确认成功页会先展示数据库分配的读者代号，
读者确认后再进入 `/archive` 首页。已登录时，Archive 导航右侧直接显示读者代号；已
登录读者主动进入 `/account` 时，只显示数据库自动分配且暂不可修改的读者代号，以及
个人邀请码。邀请码可复制、在未使用时换码，并显示过期、已使用和管理员停用状态。

邀请码状态由 `src/account/invitationStore.ts` 管理，并绑定当前 user id。切换账号会
立即清空旧状态，晚返回的旧请求不能覆盖新账号数据。每个邀请码的生成、换码和
最终可用性仍以 Supabase 数据库函数为准，前端状态不作为授权依据。

找回密码时，正在验码的邮箱与已验码状态分开保存；只有验证码成功建立匹配的
账号会话后，才显示并允许提交新密码。验证码错误保留输入步骤，取消或切换账号
使本次恢复资格失效。此保护用于产品找回流程，不改变 Supabase 对有效登录会话
调用改密接口的服务端授权策略。

## 客户端书籍离线阅读

Desktop 与已添加到主屏幕的独立窗口（Standalone Web App）复用书架和阅读器的离线能力，普通浏览器标签页不启用下载。使用方式和验证边界见
[`docs/offline-books.md`](../../docs/offline-books.md)。
阅读记录通过 `sync_reading_history` 同步，需先部署 `202609120001_reading_history_sync.sql`。
同一账号合并最近 16 条书籍／报刊记录，按最后阅读时间保留位置；章节内位置使用比例以适应不同屏幕。
本地写入后 1.5 秒内发起同步，前台恢复和联网时重试，并每 30 秒拉取其他设备的记录。
旧本地记录在首次登录时并入账号；退出／切换账号会隔离缓存。移动端清空记录会同步到账号，离线旧记录不会复活。
