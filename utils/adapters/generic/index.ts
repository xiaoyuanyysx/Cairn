/**
 * 其余 9 站的通用适配器
 *
 * 这些站点的结构差异主要在类名，先用通用选择器组覆盖「消息列表 + 角色标记 + markdown」，
 * 待拿到真实 DOM 快照后再逐站替换为专属适配器（ADR-04：新增站点不改核心文件）。
 */
import type { SiteKey } from '@/utils/shared/types';
import { SITE_TABLE } from '@/utils/shared/constants';
import { createHeuristicAdapter, type HeuristicConfig } from '../heuristic';
import { convIdFromAnywhere, convUrlFromTemplate } from '../sidebar';
import { QIANWEN_OVERRIDES } from '../qianwen';

const REMOTE_ID: Partial<Record<SiteKey, RegExp>> = {
  kimi: /\/chat\/([A-Za-z0-9_-]{6,})/,
  qianwen: /\/(?:c|chat)\/([A-Za-z0-9_-]{6,})/,
  yuanbao: /\/(?:chat|conversation)\/([A-Za-z0-9_-]{6,})/,
  // 文心一言的会话页是 `/search/{id}?enter_type=sidebar_dialog`，不是 `/chat/{id}`：
  // 规则不认它就只能落到「按标题算哈希」，于是每条会话都互相覆盖
  wenxin: /\/(?:chat|conversation|search)\/([A-Za-z0-9_-]{6,})/,
  chatglm: /\/(?:main|chat)\/([A-Za-z0-9_-]{6,})/,
  xinghuo: /\/(?:chat|conversation)\/([A-Za-z0-9_-]{6,})/,
  minimax: /\/(?:chat|task)\/([A-Za-z0-9_-]{6,})/,
  ima: /\/(?:chat|knowledge)\/([A-Za-z0-9_-]{6,})/,
};

/**
 * 文心一言：一轮一个 `chat-qa-container`（提问 + 搜索卡片 + 回答）。
 *
 * 之前完全交给结构自愈：它经常只认到「某一个容器里的几条」，同页其它轮次整段丢
 * （用户看到的就是「抓取页面对话不全」）；翻屏时又会因为「父容器 + 同标签」的锁
 * 在每屏读到不一样的东西。把容器当成消息节点交给 `splitTurnNodes` 拆开，
 * 第一屏和后续每一屏都走同一条规则，长对话才稳定。
 */
const WENXIN_OVERRIDES = {
  messageSelectors: ['.chat-qa-container', '[data-qa-pair-id]'],
};

/** 站点专属覆盖：结构差异太大（不是换选择器能解决的）时放这里，核心流程不动 */
const OVERRIDES: Partial<Record<SiteKey, Partial<Parameters<typeof createHeuristicAdapter>[0]>>> = {
  qianwen: QIANWEN_OVERRIDES,
  wenxin: WENXIN_OVERRIDES,
};

const BASE_MESSAGE_SELECTORS = [
  '[data-message-author-role]',
  '[data-message-id]',
  '[data-message-role]',
  'div[class*="message-item"]',
  'div[class*="chat-message"]',
  'div[class*="message_content"]',
  'div[class*="conversation-turn"]',
  'div[class*="message-bubble"]',
  // 排在后面：命中面更宽，只在前几条都不中时才可能被选中（打分会把关）
  'div[class*="chat-item"]',
  'div[class*="msg-item"]',
  'div[class*="qa-item"]',
  'div[class*="dialogue-item"]',
  '[class*="answer-item"]',
  '[class*="chat-content-item"]',
];

export function createGenericAdapter(site: SiteKey) {
  const meta = SITE_TABLE[site];
  const extra = OVERRIDES[site] ?? {};
  // 站点专属选择器优先，通用选择器兜底：改版/灰度期不至于直接 0 条
  const { messageSelectors: siteSelectors = [], ...rest } = extra;
  const messageSelectors = [
    ...siteSelectors,
    ...BASE_MESSAGE_SELECTORS.filter((s) => !siteSelectors.includes(s)),
  ];
  return createHeuristicAdapter({
    id: site,
    version: 3,
    displayName: meta.name,
    hosts: meta.hosts,
    // 站点规则只读 pathname；hash 路由（`#/chat/{id}`）和 `?chatId=` 由这里兜底，
    // 否则整站会话共用一个 remoteId，新采的覆盖旧的
    remoteIdFromUrl: (url) => REMOTE_ID[site]?.exec(url.pathname)?.[1] ?? convIdFromAnywhere(url),
    // 通用站点的 URL 规则是正则猜的：`/main/alltoolsdetail` 这类固定路由也会被
    // 当成会话 id → 整站共用一个 remoteId → 每采一条覆盖上一条。开启严格校验。
    strictRemoteId: true,
    // 侧边栏是 div + onClick 的站点（文心 / MiniMax / 星火）：行上没有 <a href>，
    // 批量采集只能靠点击。按当前页 URL 的形状拼出会话地址，点不动时直接导航。
    conversationUrl: (id, pageUrl) => convUrlFromTemplate(id, pageUrl),
    cleanDocTitle: (t) =>
      t
        .replace(new RegExp(`\\s*[-|–]\\s*${meta.name}.*$`, 'i'), '')
        .replace(/\s*[-|–]\s*(AI|聊天|对话).*$/i, '')
        .trim(),
    roleAttr: 'data-message-author-role',
    roleAttrs: ['data-message-role', 'data-author-role'],
    userSelectors: ['[class*="user-message"]', '[class*="userMessage"]', '[data-role="user"]'],
    assistantSelectors: ['[class*="assistant"]', '[class*="bot-message"]', '[data-role="assistant"]'],
    roleClassHints: { user: /(^|[\s_-])(user|send|human)([\s_-]|$)/i, assistant: /(assistant|bot|receive|(^|[\s_-])ai([\s_-]|$))/i },
    contentSelectors: ['[class*="markdown"]', '[class*="message-content"]', '[class*="content"]'],
    thinkingSelectors: ['[class*="thinking"]', '[class*="reason"]', 'details'],
    titleSelectors: ['[class*="chat-title"]', '[class*="conversation-title"]', 'h1'],
    modelSelectors: ['[class*="model-name"]', '[class*="modelName"]'],
    accountNameSelectors: ['[class*="user-name"]', '[class*="nickname"]', '[class*="account-name"]', '[class*="userName"]'],
    // 会话行：链接型 → 侧栏语义 → 历史/会话容器。最后几条是给「hash 路由 / 查询参数路由」
    // 和「列表用 li 包裹」的站点兜底的。
    listSelectors: [
      'a[href*="/chat/"]',
      'a[href*="/conversation/"]',
      'a[href*="chatId="]',
      'nav a[href]',
      'aside a[href]',
      'div[class*="history"] a[href]',
      'div[class*="conversation"] a[href]',
      'li[class*="item"] a[href]',
    ],
    listTitleSelectors: ['[class*="title"]', '[class*="name"]', 'span'],
    scrollContainerSelectors: ['nav', 'div[class*="sidebar"]', 'div[class*="history"]'],
    ...rest,
    messageSelectors,
  });
}
