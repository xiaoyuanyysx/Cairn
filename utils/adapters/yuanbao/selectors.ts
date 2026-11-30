/**
 * 元宝（yuanbao.tencent.com）选择器
 *
 * 从通用适配器升到专属实现的原因：元宝的会话页里，**不同回答模式的消息壳不是同一套 class**
 *  - 普通问答（快速回答 / 深度思考）是 `agent-chat__list__item--human|-ai`
 *  - 专家模式/agent 回答会多包一层卡片流（`hyc-card`、`hyc-agent-dialogue`）
 * 通用配置的 8 条 `message-item / message_content / conversation-turn` 类选择器一条都命中不了，
 * 只能掉到「结构自愈」。自愈是按「结构相似的一撮兄弟」成组的，混着几种模式时容易只圈到其中
 * 一种 —— 表现就是「只抓到专家模式那几段，快速回答和深度思考的问答没了」。
 *
 * 结构（线上 DOM，2026-11）：
 *  - 消息：`div.agent-chat__list__item`，角色写在修饰类上：`--human` / `--ai`
 *  - 正文：`div.hyc-content`（深度思考的回答常是 `hyc-content-markdown` /
 *    `hyc-content-md`），用户那侧是 `div.agent-chat__bubble__content`，输入框是 `.ql-editor`
 *  - 思考：靠「深度思考 / 已深度思考（用时 N 秒）」文案锚点定位，不写 class
 *    （class 一改就废，文案改得慢得多）
 *  - 卡片流：`div.hyc-card` 是回答内部的一块，不是一条消息
 */
export const SELECTORS = {
  message: [
    // 一条消息一个节点（human / ai 两种修饰类都命中）
    '[class*="agent-chat__list__item"]',
    // 兼容「一轮一个容器」的旧布局（问答装在一个 conv-item 里）
    '[class*="agent-chat__conv-item"]',
    '[class*="agent-chat__conversation-item"]',
  ],
  content: [
    // 正文优先，顺序即优先级：先精确的 markdown 容器，再退回气泡
    '[class*="hyc-content-markdown"]',
    '[class*="hyc-content-md"]',
    '[class*="agent-chat__bubble__content"]',
    '[class*="hyc-content"]',
    '.ql-editor',
    '[class*="markdown"]',
  ],
  title: ['[class*="chat-title"]', '[class*="conversation-title"]', '[class*="conv-title"]', 'h1'],
  model: ['[class*="model-name"]', '[class*="modelName"]', '[class*="model-select"]'],
  accountName: ['[class*="user-name"]', '[class*="nickname"]', '[class*="account-name"]'],
  list: [
    // 侧边栏 —— 元宝的类名是构建时哈希的，能匹配就先匹配，匹配不到交给
    // 公共层的「按会话链接形状兜底」（见 sidebar.ts:discoverRowsByUrl）
    '[class*="agent-side-nav"] a[href*="/chat/"]',
    '[class*="side-nav"] a[href*="/chat/"]',
    '[class*="sidebar"] a[href*="/chat/"]',
    '[class*="history"] a[href*="/chat/"]',
    '[class*="conv"] a[href*="/chat/"]',
    'aside a[href*="/chat/"]',
    'nav a[href*="/chat/"]',
    'a[href*="/chat/"]',
  ],
  listTitle: ['[class*="text-ellipsis"]', '[class*="title"]', 'span'],
  scroll: ['[class*="agent-side-nav"]', '[class*="sidebar"]', '[class*="side-nav"]', 'nav'],
};

export const ROLE_HINTS = {
  // `agent-chat__list__item--human` / `--ai`
  user: /(^|[\s_-])(human|user|send|sent|question)([\s_-]|$)/i,
  assistant: /(assistant|bot|receive|(^|[\s_-])(ai|model|agent)([\s_-]|$))/i,
};

/**
 * 会话 id 取路径**最后**一段。
 *
 * 元宝的会话 URL 有三种形态：`/chat/{convId}`、`/chat/{agentSlug}/{convId}`、
 * 以及带 query 的 `/chat/{convId}?from=...`。旧正则取第一段，遇到
 * `/chat/naQivTmsDa/8b7df1c2…` 会把 **agent slug** 当成会话 id —— 同一 agent 下
 * 所有会话共用一个 id，采集时互相覆盖，看起来也像「抓不全」。
 */
export function remoteIdFromUrl(url: URL): string | null {
  if (!/\/chat\//.test(url.pathname)) return null;
  const segs = url.pathname.split('/').filter(Boolean);
  const rest = segs.slice(segs.indexOf('chat') + 1);
  for (let i = rest.length - 1; i >= 0; i--) {
    const seg = rest[i]!;
    // 纯数字是**智能体 id**（`/chat/1`、`/chat/2` —— 侧边栏顶部的智能体入口），
    // 不是会话：点开它是该智能体的「新建对话」页。以前会把 1 当成会话 id，
    // 于是列表里混进几条「会话」，批量采集一打开就停在新建对话。
    if (/^\d+$/.test(seg)) return null;
    if (/^(bot|new|notice|discover|explore|market|home)$/i.test(seg)) return null;
    if (/^[A-Za-z0-9_-]{6,}$/.test(seg)) return seg;
  }
  return null;
}

/**
 * 会话 id → 会话页 URL。
 *
 * 批量采集的最后一步是「侧边栏点不开就直接导航到 stub.url」。元宝的侧边栏行
 * 未必是 `<a href>`（有的是 div + onClick），行上没有链接时这里负责补一个。
 *
 * **必须沿用当前页的路径前缀**：元宝的 URL 有 `/chat/{convId}`、`/chat/{agentSlug}/{convId}`、
 * `/chat/bot/chat/{convId}` 三种。一律拼成 `/chat/{convId}` 的话，站点会把 convId 当成
 * agentSlug → 打开该智能体的**空白新对话**，这正是「批量抓取总抓新建对话」的来源之一。
 */
export function conversationUrl(remoteId: string, page: URL): string | null {
  if (!/^[A-Za-z0-9_-]{6,}$/.test(remoteId)) return null;
  const segs = page.pathname.split('/').filter(Boolean);
  const chatAt = segs.indexOf('chat');
  const rest = chatAt >= 0 ? segs.slice(chatAt + 1) : [];
  if (rest.length >= 2) {
    // 当前在 `/chat/{agent}/{convId}` 或 `/chat/bot/chat/{convId}` 下：保留前缀
    return `${page.origin}/chat/${rest.slice(0, -1).join('/')}/${remoteId}`;
  }
  return `${page.origin}/chat/${remoteId}`;
}
