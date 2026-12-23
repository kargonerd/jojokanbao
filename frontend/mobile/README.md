# JOJO 看报 Mobile

`@jojo/mobile` 是 JOJO 看报的 Android/iOS 客户端，使用 Expo 55、React Native 0.83、React Navigation 和 Zustand。

## 产品与架构

- 首页、资料库、搜索、AI、时事、账号、设置与阅读记录均为原生 React Native 界面。账号入口与手机 Web 一样位于右上角，并使用与 Web 共用的 `@jojo/auth` 登录状态。
- 报刊目录、期号格式、CDN/搜索地址与特殊 PDF 文件规则来自 `@jojo/content`，Web 和 Mobile 共用一份领域代码。
- 搜索结果可在列表中展开、收起文章全文，原版 PDF 使用独立入口打开。账号设置的“关于”页提供反馈渠道、唯一的“支持 JOJO 看报”捐助入口和版权说明，与 Web 共用 `@jojo/content` 中的公开项目信息及收款码。
- 报刊阅读页使用本地 Expo 原生模块 `jojo-pdf`（Android `PDFium` 双层瓦片缩放视图 + iOS `PDFKit`），直接复用客户端 `@jojo/content` 磁盘缓存解析 Delivery 清单，并在原生层按 `256KB` 分块流式拉取 HTTP Range、原地解开 JOJO `.jox` 字节掩码并落盘缓存，支持版面目录跳转高亮、搜索结果正文红框定位、清晰度档位、墨水屏边缘无残影翻页及原生解密导出保存。
- 原生栈负责 iOS 侧滑返回、Android 系统返回、系统分享、安全区、触感反馈、日期选择和底部导航。
- AI Tab 与书籍阅读页的书内 AI 直接流式请求国际 Makers Agent；AI Tab 的历史对话按账号保存在本机，服务端不保存聊天历史。
- 时事 Tab 直接读取 JOJO Delivery 时间线，使用原生虚拟列表、按页加载和按需图片解码；全文仅在详情页使用单个 WebView 排版，并提供译文切换、出版方原文、选中文本 AI 解释与内容纠错。登录后可在正文中划线、写想法，笔记通过 Supabase 批注 RPC 与 Web 端共用同一份数据。
- 标准版与 Android 墨水屏版是两个独立 release，不提供运行时切换。墨水版固定使用黑白高对比主题，关闭动画、过渡、阴影与列表回弹，并可与 Android 标准版同时安装；墨水版不发布 iOS。
- iOS 与 Android 标准版共用领域和页面代码，但由原生栈分别承载导航、列表、安全区、键盘、日期选择与触感。iOS 使用 Hermes 和 React Native New Architecture；长列表保留原生虚拟化，并只在 Android 启用可能导致 iOS 行缺失的视图裁剪优化。

## 缓存与离线边界

- 阅读进度、批注和偏好通过 AsyncStorage 保存；阅读记录不代表整本内容已下载。书籍的离线划线和笔记按账号保存在本机，时事文章的划线存在服务端、随账号在各端同步，不写入本机存储。
- 书籍与时事的公共内容磁盘缓存位于 App 的 document 目录，总计最多 128 MiB / 4096 个对象；旧版本的 cache 文件在读取时迁入。优先保留封面快照、关键目录和时事列表，其余按写入时间淘汰。内存字节缓存最多 16 MiB / 128 个对象。
- 无版本号的目录和清单在 5 分钟后需要更新，带内容版本的章节和图片为 7 天。书籍优先读取已有本地副本，过期只触发后台更新；断网或超时不会因此删除副本。总目录也必须入缓存，避免已缓存正文被目录请求阻断。
- 在线阅读时预取当前章节前后各一章及其图片；书架支持按单本下载完整章节、搜索索引与关联图片到本地持久目录离线阅读，详见 [`docs/offline-books.md`](../../docs/offline-books.md)。未加入离线下载且未被缓存命中的内容仍需要联网。
- 封面另存为按书籍与分卷 ID 可直接读取的快照；继续阅读和书架无需先读取总目录才能显示旧封面。书架按账号保存本地列表，先展示副本再后台同步，网络错误不清空书架。
- 时事先恢复最近可用的列表快照（最多 6 页），后台每分钟及回到前台检查更新；有新内容时显示“查看 N 条新动态”，点击后才替换当前列表。下拉刷新失败保留旧列表，已读正文及图片可从缓存恢复。尚未读取或预取的正文仍需联网。
- 书籍目录、封面和阅读页加载失败后，在页面可见且 App 位于前台时每 15 秒重试；回到前台也会重试。章节重试保留当前章节，成功后停止重试。
- 正文开头已有章节标题时直接保留原文标题；判断是否重复时忽略内部注号，保留注释链接和返回锚点，不额外打印一次目录标题。
- 书籍翻页脚本随正文初始化，加载回调可幂等补启动；收到当前章节的就绪确认后才执行定位。启动失败显示重新加载入口，阅读进度更新不重载正文，连续翻页跨章保持工具栏显隐状态。
- 本地登录身份从 Supabase 原有会话存储恢复，访问令牌刷新失败不应表现为主动退出；服务端操作仍由 Supabase 校验，真实退出和账号切换优先于延迟的本地读取。
- 报刊 PDF 在原生层按 `256KB` 分块缓存已解掩码的片段（最多 192 MiB LRU），已读页面与导出保存可直接复用本地分块，但仍不代表整期内容永久离线下载保证。

## 本地开发

在仓库根目录运行：

```bash
pnpm install
pnpm dev:mobile

# 启动固定墨水屏变体
pnpm --filter @jojo/mobile start:eink
```

可选环境变量：

```dotenv
# 默认 https://reader.jojokanbao.cn
EXPO_PUBLIC_READER_BASE=https://reader.jojokanbao.cn
EXPO_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY=your-publishable-key
# 默认 https://agent-global.jojokanbao.cn/ask
EXPO_PUBLIC_AGENT_API_URL=https://agent-global.jojokanbao.cn/ask
# 默认 https://agent-global.jojokanbao.cn/ask/times
EXPO_PUBLIC_TIMES_AGENT_API_URL=https://agent-global.jojokanbao.cn/ask/times
```

`EXPO_PUBLIC_AGENT_API_URL` 指向三端共用的统一入口 `/ask`（Times 为 `/ask/times`），
与 Web、Desktop 一致。`/rag` 与 `/times` 已降级为 Agent 项目内部路由，客户端不再直连。

质量检查：

```bash
pnpm --filter @jojo/mobile typecheck
pnpm --filter @jojo/mobile test
pnpm --filter @jojo/mobile run doctor
pnpm --filter @jojo/mobile validate:ios
pnpm --filter @jojo/mobile build
pnpm --filter @jojo/mobile build:eink
```

`build` 生成 Android 与 iOS 的 production JS bundle，用来在 CI 中发现 Metro/跨包解析问题；商店原生包由 EAS 生成。
PR CI 还会在 macOS runner 上编译 iOS Release、启动 iPhone Simulator、安装并运行 App 10 秒，同时保留首屏截图与进程日志。

账号登录需要上述两个 Supabase 公共环境变量。本地构建前应写入 shell 环境；EAS 构建前应在对应 EAS environment 中创建同名变量。

## Android / iOS 构建

开发客户端：

```bash
eas build --platform android --profile development
eas build --platform ios --profile development

# 无需 Apple 签名的 production-like 模拟器包
eas build --platform ios --profile ios-simulator
```

正式商店包：

```bash
eas build --platform all --profile production
eas build --platform android --profile eink-production
```

标准版的 Android 包名与 iOS Bundle ID 为 `com.luoxixi.jojokanbao`，Android 墨水版包名为 `com.luoxixi.jojokanbao.eink`。两条 Android 发布线共用同一份代码和 EAS project，但各自使用独立商店应用标识；首次构建墨水版时需要为新包名生成凭据。`app.json` 使用商店接受的纯数字 marketing version，`package.json` 可用 `-rc*` 标识仓库预发布；生产包使用 EAS 远端 build number/version code，避免 CI 重复上传相同构建号。更换证书、团队或 Expo 项目时，先执行 `eas init`/`eas credentials`，不要把签名文件提交到仓库。

## TestFlight（iOS）

`.github/workflows/release-mobile-ios.yml` 的手动运行只创建签名的 App Store archive；推送匹配 `frontend/mobile/package.json` 版本的 `mobile-ios-v*` tag 时，会构建并将同一个 EAS build 提交到 TestFlight，不会自动送 App Review。

首次启用前需要完成以下一次性配置：

1. 使用有权限的 Apple Developer 账号交互运行一次 `eas build --platform ios --profile production`，让 EAS 建立 Distribution Certificate 和 Provisioning Profile；
2. 在 App Store Connect 创建应用记录，并在 GitHub Actions repository variable `IOS_ASC_APP_ID` 中保存其数字 Apple ID；
3. 在 EAS 中保存 App Store Connect API Key，并确认 GitHub Actions repository secret `EXPO_TOKEN` 有权访问当前 EAS project。

发布示例：

```bash
git tag mobile-ios-v0.0.1-rc1
git push origin mobile-ios-v0.0.1-rc1
```

TestFlight 处理完成后仍需在 App Store Connect 中选择测试组；正式上架继续由人工选择已经验证的构建并提交 App Review。

## GitHub Release（Android）

标准版和墨水版各自使用独立 workflow，发布方式与桌面端一致：手动运行时生成 Actions artifact，推送匹配 `frontend/mobile/package.json` 版本的 tag 时，自动通过 EAS 构建稳定签名 APK，并把 APK 与 `SHA256SUMS.txt` 发布到 GitHub Release。

- `.github/workflows/release-mobile.yml`：标准 Android，tag 为 `mobile-v*`
- `.github/workflows/release-mobile-eink.yml`：墨水 Android，tag 为 `mobile-eink-v*`

首次启用前需要完成两项一次性配置：

1. 分别交互运行一次 `eas build --platform android --profile release` 和 `eas build --platform android --profile eink-release`，为两个 Android 包名建立各自稳定的 keystore；
2. 在 GitHub Actions repository secrets 中添加有权访问本 EAS project 的 `EXPO_TOKEN`。

发布示例：

```bash
git tag mobile-v0.0.1
git push origin mobile-v0.0.1

git tag mobile-eink-v0.0.1
git push origin mobile-eink-v0.0.1
```

OTA 不维护 beta/preview 客户端。`Release · Mobile OTA Rollout` 只向
`production-standard` 或 `production-eink` 发布，并强制新更新从部分用户开始；后续使用
update group ID 放量到 100% 或回滚。

正式发布后每个包名必须持续使用各自同一套 EAS Android 凭据，否则已安装用户无法覆盖升级。两个 GitHub Release workflow 都只构建 Android APK，不包含 iOS job。

## 鸿蒙边界

当前不能从 Expo 工程直接生成 HarmonyOS NEXT 包。OpenHarmony 的 RNOH 工具链是独立原生工程，并且第三方原生模块需要各自的鸿蒙实现。为了降低后续迁移成本，本客户端已经做到：

- 领域模型、搜索客户端、URL 规则和阅读 bridge 都是平台无关 TypeScript；
- 原生能力集中在 WebView、AsyncStorage、DateTimePicker、Haptics 与导航层；
- 主界面只使用 React Native 基础组件，不依赖 Skia、Reanimated 或私有原生 UI。

真正交付鸿蒙包仍需单独建立 RNOH/DevEco 工程，逐项替换上述 5 类原生依赖并完成签名、真机和应用市场验证；在这条链路验证前，不应宣称已经支持鸿蒙。

## 书籍离线阅读

书籍可以在书架按卷下载到本机，完整保存后显示“可离线”，点封面直接阅读。进度、取消、重试及删除下载均放在对应书籍下，不设置独立管理页面或账号中心入口。
本机存储、账号隔离及测试说明见 [`docs/offline-books.md`](../../docs/offline-books.md)。
