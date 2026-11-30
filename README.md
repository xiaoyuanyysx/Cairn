# AI 对话沉淀助手（ai-chat-keeper）

把 DeepSeek / 豆包 / Kimi / 通义 / 元宝 / 文心 / 智谱 / 讯飞 / MiniMax / ima / ChatGPT
共 11 个平台的对话，沉淀成本机 Markdown 知识库（Grok、Duck.ai、Claude、Gemini 已下线：数据保留、不再采集）。

- 数据只在本地：会话存 IndexedDB，导出为普通 `.md`
- 唯一外发：你自己配置的 AI 服务（也可用本地 Ollama，完全离线）
- 意图闸门：像「整理我最近的对话」才外发，通用知识提问本地拦下

## 技术栈

WXT 0.21 + Vue 3.5 `<script setup>` + Pinia + vue-router（hash）+ ECharts 5 + TypeScript（strict），Manifest V3，
Chrome/Edge 用 `side_panel`，Firefox 用 `sidebar_action`。

## 目录

```
entrypoints/
  background.ts        注册 73 个 RPC handler、装配调度与 Port 心跳
  content.ts           cs.* 方法：detectAccount / readiness / parse / list / open
  floating.content.ts  页面内小窗（iframe 复用 sidepanel）+ 可拖动悬浮球（左键开侧边栏）
  sidepanel/           侧边栏 / 页面内小窗：今日三卡、批量抓取、保存位置
  dashboard/           看板：10 个分析视图 + 路由深链
  settings/            设置页（options_ui，复用 dashboard 的 Settings 视图）
utils/
  shared/              类型、常量（站点表/权限同源）、错误码、纯工具
  messaging/           Envelope 协议、guards、client/server、Port
  db/                  IndexedDB 薄封装 + 18 个 store 的 repo
  settings/            默认值、白名单深合并、Key 掩码
  fs/                  FSA / Downloads 双通道、原子写、句柄落库
  adapters/            14 站适配器（启发式工厂 + 每站选择器）
  export/              命名、Markdown 渲染、manifest 防抖、磁盘核对（sync）
  intent/              Level 0 纯同步规则 + Level 1 合并
  ai/                  4 类 provider、prompt 版本、预算、缓存
  services/            capture / export / classify / ai / stats / sites / system
components/            base、charts、domain
stores/                settings / scheme / ui / job
tests/                 vitest 单测（hash、命名、Markdown、意图、归一化、检索）
public/                静态资源，原样复制到产物根目录
  icon/                16 / 32 / 48 / 96 / 128 五种尺寸
  _locales/zh_CN/      manifest 文案（extName / extDesc）
```

## 开发

```bash
npm install
npm run dev            # Chrome
npm run dev:firefox
npm run test           # vitest
npm run typecheck      # vue-tsc --noEmit
npm run build          # 产物在 .output/
npm run zip
```

首次安装会直接打开看板概览；没有单独的引导页——保存位置与 AI 都收在看板和侧边栏里。

浏览支持的 AI 站点时，页面右下角会常驻一个悬浮球（挂在 `<html>` 上、z-index 取 int 上限，不会被站点浮层盖住）：**左键打开侧边栏**、**按住可拖动**（位置记在 `storage.local`，跨站点共用）、**右键退出**（本标签页内不再出现）。页内小窗只在浏览器**没有**侧边栏能力时出现（此时才会自动弹，或由悬浮球打开）；支持侧边栏的 Chrome/Edge/Firefox 不再弹小窗。「自动弹窗 / 显示悬浮球」都能在设置里关掉。工具栏图标点击也是优先打开侧边栏，只有拿不到侧边栏时才回退页内小窗。

保存目录只需授权一次：扩展页面（看板 / 设置 / 侧边栏）打开时会先探一次权限，未授权则在用户第一次点击时静默补一次；点采集按钮时也会先确保授权，之后同一浏览器会话里不再打扰。

「本地文档库」与磁盘上的文件是**对账**关系：打开页面会自动核对一次（仅已绑定且已授权时静默进行），也可以手动点「同步磁盘」。文件被删 → 对应会话回到「待落盘」并可在补落盘时重写；文件被移动 → 按 front matter 的 `site + remote_id` 找回并更新索引；标题/时间变了导致文件名过期 → 按新名字重写并删旧文件；磁盘多出、库里没有的文件 → 能匹配回会话就重新登记，匹配不上的只提示不删。列表可勾「仅已落盘」，详情会显示实际文件路径与写入时间。

AI 问答的召回用与建索引**同一套分词**（`Intl.Segmenter`）：索引里存的是「部署」「方案」这样的词，所以提问要先分词再逐词查倒排，按「命中词数 + 位次」排序取前 6 条会话当上下文。查询词查不到时会退化为前缀匹配，再退一步用标题子串兜底；一条都没召回时不会调模型（省掉那句「暂无资料」），而是直接提示「先抓取 / 去重建索引 / 换个更具体的说法」。设置 → 存储里的「重建检索索引」会按当前分词规则重刷全部会话的词条（标题 + 首问 + 前 6 条消息前 200 字）。

侧边栏列表按「行」识别，不依赖具体类名：新版站点（千问 PC 等）的会话条目是 `div[data-session-id]` 这类**没有 `<a href>` 的 Tailwind 行**，行内标题在 `.text-ellipsis` 里，行上的 `data-session-active` / `aria-current` 表示当前打开的会话。`utils/adapters/sidebar.ts` 负责找行、取 id/标题、判选中、合成点击；切会话是否成功看「URL 变 / 行变高亮 / 消息区内容变」三者之一，URL 不变（纯 SPA）也能继续采。会话身份优先取 URL 里的 id，取不到再用行上的 `data-*id`，避免所有会话挤成一条记录。

聊天区是虚拟列表时（只挂载可见的几条消息）不会再「抓一半」：消息节点带 `data-message-id` 这类稳定 id 时，采集会先把视口对齐到最底部（用户可能正停在半截回看旧消息），再一屏一屏往上翻到底，按 id 去重、用重叠锚点还原顺序，翻完恢复原滚动位置。屏数和时间**都不封顶**：一屏能装几条取决于单条消息多高，一条几千字的长回答可能就占满整屏，因此终止条件只有「翻到顶」「连续空转（页面不再产生新消息）」「请求被取消」三个，导完为止 —— 几百条的会话翻几分钟也照样导出完整；`maxScrollSteps` 只在单测里用来复现「被掐断」的场景。消息 key 是数字序号时（DeepSeek 的 `data-virtual-list-item-key`）还会算出缺了哪几条，用二分把视口移到目标序号再补采；确实没翻到顶或仍有洞时才会标 `partial`，不冒充完整会话。没有稳定 id 的站点保持单遍解析，避免把重复内容误去重。

**只按 key 去重不够**：`data-virtual-list-item-key` 这类属性是「列表项序号」而不是消息 id，往上加载更早的消息后，已有项的序号会整体顺移 —— 同一批消息下次扫到就是新 key，导出的 md 会前半段正常、后半段整段复读。所以跨屏累积时还会用内容指纹兜一层：同角色、内容相同（或一方是另一方的片段）视为同一条，只保留更完整的那份；两段拼接一律先做重叠/包含消重，不会 `A + '\n\n' + A`。检测到序号在漂移（内容撞车但 key 不同 ≥ 3 次）时直接放弃二分补洞，因为序号和 DOM 位置已经对不上。另外 `domToText` 会跳过 `hidden` 与 inline `display:none` / `visibility:hidden` 的节点 —— 有些站点把同一段文字再复制一份给读屏器（`aria-hidden` + `visibility:hidden`），按 `textContent` 遍历会把正文读两遍。因为不限时，侧边栏在采集期间把按钮换成「停止采集」，走 `capture.cancelActive → cs.abort` 真正中断，被中断的那次不入库。

千问（`www.qianwen.com`）的结构和通用假设差得最远，单独用 `utils/adapters/qianwen.ts` 覆盖：消息节点是 `div.chat-round[data-chat]`，**一轮里同时装着提问（`[data-chat-question-wrap]`）和回答（`.qk-markdown`）**，所以要拆成两条消息；列表是 react-window 虚拟滚动（容器 `.message-list-scroll-container`），采集时按 `data-chat` 去重、一直向上翻到顶累积（不设屏数/时间上限）。老版本页面（节点带 `data-message-id`、一条节点一条消息）仍走通用逻辑，不会被误拆。

豆包（`www.doubao.com`）改版后也单独校准过（`utils/adapters/doubao/`）：消息节点是 `div[data-message-role="user|assistant"]`（`send_message` / `receive_message`），角色直接写在属性上，不用再靠类名或奇偶去猜——虚拟列表一次少挂几条时，奇偶判定会把整段对话的角色反转。正文取 `[data-container-type="block-v2"]` 整块而不是第一个 `[data-testid="message_text_content"]`，因为一条回答常被拆成「文字块 → 图片块 → 文字块」，只取第一个文字块就会丢掉后半段。思考过程在 `.collapse-wrapper` 里，**里面用的也是** `[data-testid="message_text_content"]`，不排除就会被当成回答导出；`data:image/svg` 的懒加载占位图按装饰图过滤，同一张图的「缩略图 + 原图」两份渲染按资源路径去重，导出的 md 里不会同一张图连着出现两遍。侧边栏条目是 `div[data-testid="conversation-list-v2-item"][data-conversation-id]`（没有 `<a href>`），当前会话标在 `data-conversation-active="true"` 上。同一份列表里还混着一个跟对话同级的「服务通知」（内容是抖音商城的订单通知），点开没有任何问答，被当成会话采集只会污染列表并报「未解析到消息」：`utils/adapters/sidebar.ts` 现在会把它当**非会话行**剔掉 —— 标题整串命中「服务通知 / 通知中心 / 系统消息…」（允许尾部未读数）即丢弃，标题不像时再看行自身 `data-testid`/`data-*` 里的 `notice|notification|announcement` 语义与链接是否指向通知页；用户自己起的「服务通知怎么关闭」这类标题不受影响。

带文件的回复（千问帮你生成文档/代码时的那张卡片）也能采：卡片本身也带 `data-message-id`，如果按「带 id 就算消息」的老规则走，助手正文会被两张卡片顶掉。现在 `utils/adapters/cards.ts` 会把 `data-qianwen-card`、`data-card-type="office_card"`、`[class*="office-card"]` 这类节点识别为**内容块而不是消息容器**，从卡片上读文件名/大小/格式并登记成附件，正文里只留一行 `[文件] 文件名` 占位。若站点连消息外壳都没有（只有卡片带 id），则退化为「把这段 markdown 正文当一条助手消息」，保证不整段丢失。代码块会把 `react-syntax-highlighter` 的行号栏和「文本/复制」这层工具栏剔掉，导出的围栏代码不会每行粘一个行号。

Kimi（`www.kimi.com`）换到新版前端后也单独建了适配器（`utils/adapters/kimi/`）：消息不再是 `[data-message-id]`，而是 `div.chat-content-item.chat-content-item-user|assistant` + `data-archer-id`，通用选择器一条都命中不了（表现就是「未解析到消息」），所以不能靠通用配置。正文统一取 `div.segment-content-box`（不含底部「编辑/复制/分享」操作栏，也不含头像 canvas）。最容易踩的是**思考块**：它和回答用的是同一套 markdown 容器，且排在最前面 —— 按 `[class*="markdown"]` 取第一个，导出的「回答」其实是英文思考过程。现在把整个 `.toolcall-flow`（含「思考过程」摘要按钮）从正文里排除，思考正文单独从 `.toolcall-content-text` 取，真正的回答在 `.toolcall-rollup__tail` 里。附件那块：图片真实文件名在 URL 的 `?filename=` 上（路径末段是哈希），文件卡的名字在 `.file-card-info-name`、格式在 `.file-ext`；`cards.ts` 补了这两条规则，不然一份 `项目分享.docx` 会被导出成「docx」。附件现在按 DOM 顺序排（截图在前、文件卡在后），跟页面上看到的一致。

### 抗改版：四层降级，改版不再等于空白

站点改 class 是常态，逐站改选择器改不完。所以采集链路上做了四层降级，核心思路是「宁可糙，不可空」：

1. **打分自愈（`resolveMessageNodes`）**——不再「第一个有命中的选择器组就赢」。给每组候选按「角色证据率 / markdown 结构率 / 节点数 / 长度是否合理 / 角色是否交替」打分，第一组低于 58 分才去看别的组，备选组要到 62 分**且比第一组高 10 分**才替换（两个条件是为了避免两组都一般时来回抖动、把条数弄乱）。这样「老选择器还能命中、但命中的是整页容器」这种情况能被自动纠正，而不是静默导出错误内容。单条消息的会话（新对话、只有一问一答）不会被当成「数量不够」扣分，配置组仍是首选。
2. **结构自愈（`utils/adapters/structure.ts`）**——**一个选择器都没命中**时（真改版、或从没专门适配过的站点），不再直接判 0 轮。改问「页面上哪一组同级节点像一段段对话」：找 ≥2 个**结构相似**的兄弟节点、看组内是否有段落/列表/代码块、能否判出角色、长度是否合理，同时罚掉「清一色链接」（导航/历史列表）、「平均不到 15 字」（按钮组）、「平均上万字」（整页容器）、「窄且靠左」（侧边栏）。取最高分，低于 45 分就返回 null（宁可不猜）。这一层不看任何 class，连哈希类名的页面也能切出轮次。
3. **文案锚点（`utils/adapters/anchors.ts`）**——思考块改成「文案 + 可交互语义」双条件定位：`思考过程 / 已深度思考 / 思考已完成 / 思考了 N 秒` 这类 UI 文案要过产品、设计、翻译，改版几乎不动，比 `[class*="thinking"]` 稳得多。只按文案匹配会误伤「正文里提到思考过程」的段落，所以要求它同时是按钮/折叠标题，且容器不能就是整条消息。命中后按元素剔除（克隆前后用子节点序号路径对齐，不动页面真实 DOM）。
4. **文本快照兜底（`utils/adapters/snapshot.ts`）**——连块都分不出来时，才退成一条 `snapshot: true` 的整页文本（先剔 `nav/aside/header/footer`、目录型链接容器、命名含 sidebar/toolbar 的框架，再转文本）。两种降级都照常入库、可搜索可导出：`recovered`（分块）导出文件头会写「降级解析：轮次顺序可靠、角色可能是猜的」，`snapshot`（整页文本）写「页面文本快照」。它们**只用来补空白**：已有更好的结构化记录时保留旧数据并报 `E_PARSE_EMPTY`，绝不拿降级结果顶掉完整会话。健康度仍会亮 warning，提醒去修适配器——兜底是为了不丢数据，不是为了让改版隐身。侧边栏面板在采集完成时会直接标出「· 降级解析 / · 文本快照」，资料库详情也有对应徽章。

消息里的图片以前是被整棵跳过的：只发一张图、不打字的那一轮，正文就是空的，导出的 md 里只有「**我** / （空）」，根本看不出发生过什么。现在 `domToText` 会把能访问的图片写成 `![alt](src)`；`blob:` / `data:` 这类导出后必然失效的链接只留 `[图片：alt]` 文字占位，不会往文件里塞坏图。附件块也跟着**所属的那条消息**走（用户发的图在「我」下面、助手产出的文件在助手内容下面），不再统一挪到该轮助手末尾；正文为空但有附件时不写「（空）」。头像/表情/公式/站点图标按 class、alt、src 和显式小尺寸过滤，不会混进正文或附件列表。

卡片归属按**类型**判、不按 DOM 位置：带 `data-qianwen-card` / `data-card-type` / `data-c="result_card"` 的是 AI 生成的结果，算助手；其余（用户上传的附件）算用户。千问有时把生成的文件渲染在提问下方、甚至包进提问的包裹层里，按位置判就会出现「AI 的文件跑到我下面」。另外，AI 的「深度思考」也用 `.qk-markdown` 渲染、和回答长得一模一样，现在会单独摘到 `thinking`（导出时折叠成「思考过程」），正文里不再出现「我会先理解你的目标、输入内容和预期结果……」这类开场白；思考块嵌在回答容器里也会被剥掉。

「抓不全」时先导页面快照：**看板 → 设置 → 诊断 → 导出页面快照**。它会读取当前打开的每个站点标签页，输出 JSON：每个消息选择器的命中数、实际生效的选择器、解析出的轮数与每轮前 60 字、侧边栏认出的会话（含选中项）、文件卡片数量（分 AI 生成 / 用户上传）与名字、页面里出现的 `data-*` 属性、可滚动容器尺寸。JSON 里的 `insight` 会把「解析决策」也写出来：这次的消息节点是**配置选择器**还是**结构自愈**给出的（附两者得分）、文案锚点定位到几处思考块、命中的是哪句文案——这两个机制在正常采集里不改变行为，所以平时是隐形的，只有看这里才知道它有没有兜住。

装好后在 `chrome://extensions` 点「加载已解压的扩展程序」指向 `.output/chrome-mv3`。**改动代码后必须点卡片上的刷新图标**，只刷新页面不会更新后台脚本。

### 附件要能看出「是什么」

图片和文件在导出的 md 里不再是一行 `[图片]`：

- 命名规则收口在 `utils/adapters/naming.ts`，优先级 `alt` → URL 的 `?filename=` → 路径末段（纯哈希/`obj`、`gen` 这类路径词不算）→ 占位。名字缺扩展名时按 mime 补，`~tplv-` 这类 CDN 派生参数会剔掉（`abc.jpeg~tplv-cthumb.png` → `abc.jpeg`）。
- 正文里的图片写成 `![界面截图.png](url)`；拿不到名字就写 `![资料](url)`，`blob:`/`data:` 这类导出后必然失效的图写 `（资料）`，不写坏链接。
- 文件卡片写 `[资料] 项目分享.docx（2.0 MB）`（原来叫 `[文件]`，名字读不到时只写 `[资料]`）。
- 附件块的名字同样补扩展名，格式显示成 `DOCX · 2.0 MB` 而不是 `application/vnd.openxml…`。

### 元宝「消息抓取不全」

三个原因都在采集链路上，已一起修：

1. **没有稳定 id 就不翻屏**：元宝的消息节点没有 `data-message-id`，旧逻辑只在「每条都有 id」时才向上翻屏累积，于是只抓到首屏。现在没有 id 时用**内容指纹**（角色 + 长度 + 开头 120 字）当跨屏 key，照样累积；判重时对指纹 key 放宽角色要求（角色靠 class 猜，翻屏时 index 变了会误判成另一条）。
2. **每屏重新决策「用哪组节点」**：虚拟列表每屏节点数不同，打分/结构自愈会算出不同结论，组被换来换去就漏消息，还特别慢。现在首屏定下选择器（或自愈组的父容器 + 标签）后就锁定，后续按同一规则读。
3. **readiness 白等到超时**：选择器全不命中的站点，`countMessages` 恒为 0，readiness 认为「还没渲染完」，一直等到超时并把会话标成不完整。现在零命中时退一步用结构自愈数一次（缓存 1.5s，不会每次轮询都扫全页）。
4. **容器级 `data-id` 被当成消息 id**：有些组件把同一个 `data-id` 挂在一屏所有消息上，按它去重会把整页压成一条。现在同一屏里同一个 id 出现在两个以上节点就判定不可信，退回内容指纹。

## 关键取舍

| 决定 | 原因 |
| --- | --- |
| 单写者（只有 Background 写库） | MV3 多上下文并发写会互相覆盖；UI 直写会抛 `E_READONLY_CONTEXT` |
| 目录句柄在 Dashboard/Options 落库 | `FileSystemDirectoryHandle` 过不了 `sendMessage` 的 JSON 序列化，`utils/fs/handleStore.ts` 是唯一例外 |
| 长短请求分离 | 短请求 `sendMessage` + 超时；采集/导出/AI 走命名 Port + 20s 心跳 |
| contentHash 幂等 | 标题 + 模型 + 每轮正文/思考的规范化哈希，没变就不重写文件 |
| dailyStats 物化 | 首页/趋势不做全表扫描，采集时增量累加，可 `stats.rebuild` 重算 |
| 适配器静态注册 | MV3 内容脚本里 `import()` 受限，14 站配置只有几 KB，静态更稳 |
| i18n 文案放 `public/_locales` | WXT 只把 `public/` 内容复制进产物。`_locales` 若留在项目根目录，manifest 的 `default_locale` 就找不到子树，扩展直接拒绝加载 |

更多设计依据见 `docs/PRD.md`、`docs/ARCHITECTURE.md`、`docs/INTERFACES.md`。
