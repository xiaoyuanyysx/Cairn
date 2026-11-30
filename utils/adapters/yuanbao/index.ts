/**
 * 元宝适配器（v3）
 * 会话页：https://yuanbao.tencent.com/chat/{convId} 或 /chat/{agentSlug}/{convId}
 *
 * 为什么要有专属实现（v2 通用配置抓不全）：
 *  1. 通用选择器一条都命中不了元宝的消息壳，全靠结构自愈；
 *  2. 元宝同一会话里混着「快速回答 / 深度思考 / 专家模式」三种回答，壳结构不同，
 *     自愈按「结构相似的兄弟」成组时容易只圈到一种，另一种整段丢；
 *  3. 消息节点没有 data-message-id，翻屏去重全靠内容指纹 —— 指纹一变就会
 *     「最后一段问答前后各出现一遍」。
 *
 * 这里把「哪些节点是消息」固定成站点级知识（`agent-chat__list__item` + 角色修饰类），
 * 让三种模式都进同一组；内容/思考/附件仍走通用的那套（文案锚点、卡片识别、图片命名）。
 */
import { createHeuristicAdapter } from '../heuristic';
import { conversationUrl, remoteIdFromUrl, ROLE_HINTS, SELECTORS } from './selectors';

export const adapter = createHeuristicAdapter({
  id: 'yuanbao',
  // 通用适配器是 v2；专属实现接着往上编，日志/健康度里能看出换过实现
  version: 4,
  displayName: '腾讯元宝',
  hosts: ['yuanbao.tencent.com'],
  remoteIdFromUrl,
  conversationUrl,
  cleanDocTitle: (t) =>
    t
      .replace(/\s*[-|–]\s*腾讯元宝.*$/i, '')
      .replace(/\s*[-|–]\s*(元宝|AI|聊天|对话).*$/i, '')
      .trim(),
  messageSelectors: SELECTORS.message,
  // 角色写在 class 上（--human / --ai），比「按 index 交替猜」稳：
  // 专家模式一条回答可能跨多个块，靠猜会把整轮角色猜反
  userSelectors: ['[class*="list__item--human"]', '[class*="bubble--user"]'],
  assistantSelectors: ['[class*="list__item--ai"]', '[class*="bubble--ai"]'],
  roleClassHints: ROLE_HINTS,
  contentSelectors: SELECTORS.content,
  // 思考块不写 class 选择器：元宝的折叠块 class 换过几轮，靠「已深度思考」这类
  // 文案 + 可交互语义定位更稳（anchors.ts），写死 class 反而会把回答一起切掉
  thinkingSelectors: [],
  thinkingAnchors: true,
  titleSelectors: SELECTORS.title,
  modelSelectors: SELECTORS.model,
  accountNameSelectors: SELECTORS.accountName,
  listSelectors: SELECTORS.list,
  listTitleSelectors: SELECTORS.listTitle,
  scrollContainerSelectors: SELECTORS.scroll,
});
