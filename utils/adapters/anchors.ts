/**
 * L2 · 文案锚点（站点无关）
 *
 * 站点改版最常动的是 class 名（哈希前缀、BEM 重排、组件库升级），
 * 而「思考过程」「已深度思考」这类 UI 文案要过产品、设计、翻译和用户习惯，
 * 改的频率低一个数量级。所以把「这块是不是思考区」从 class 判断改成
 * 「文案 + 可交互语义」双条件判断，跨站点通用，写一次管很久。
 *
 * 双条件是必要的：只按文案匹配会误伤正文里**提到**「思考过程」的段落。
 * 所以要求它同时是按钮/折叠标题（或处在折叠壳内），且容器不能就是整条消息。
 */

/** 各家「思考区」标题的常见写法；用前缀匹配，允许后面跟耗时（「思考了 12 秒」） */
const THINKING_LABEL =
  /^(思考过程|思考中|思考已完成|思考完成|已深度思考|深度思考|已思考|正在思考|思考了|Thinking|Thought for|Reasoning|Reasoned)/i;

/** 折叠壳的常见命名，作为「容器边界」的线索 */
const COLLAPSE_HINT =
  '[class*="think"],[class*="reason"],[class*="toolcall"],[class*="collapse"],[class*="fold"],[class*="process"],[class*="accordion"],[data-testid*="think"],[data-testid*="collapse"]';

/** 标题本身的可交互语义 */
const INTERACTIVE_SELECTOR = 'button,[role="button"],summary';

function normalizeLabel(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().replace(/[:：]$/, '');
}

/**
 * 从锚点往上找「该被整体剔除的容器」。
 *
 * 返回 null 表示这条文案不像折叠标题（大概率是正文里顺口提到），
 * 宁可漏掉也不要切掉用户真正的回答。
 */
function containerOf(label: Element, root: Element): Element | null {
  const interactive = label.closest(INTERACTIVE_SELECTOR);
  const from = interactive ?? label;
  const hinted = from.closest(COLLAPSE_HINT);
  const box = hinted ?? (interactive ? interactive.parentElement : null);
  if (!box || box === root || !root.contains(box)) return null;
  // 容器大到接近整条消息：说明匹配到的是正文里的文字，不是折叠块
  return box;
}

/**
 * 找一条消息里的思考块容器（按文档顺序）。
 * 只返回最靠上的那几个，避免一条消息里多个「思考」标签重复切出空正文。
 */
export function findThinkingAnchors(root: Element, limit = 2): Element[] {
  const out: Element[] = [];
  // 便宜的闸门：整条消息里连「思考/Thinking」都没有，就不必去扫标签了
  // （翻屏时这一步会被重复调用，宁可先做一次字符串判断）
  if (!/思考|Thinking|Reasoning|Thought/i.test(root.textContent ?? '')) return out;

  let candidates: Element[] = [];
  try {
    candidates = Array.from(root.querySelectorAll('button,[role="button"],summary,span,div'));
  } catch {
    return out;
  }

  for (const el of candidates) {
    const text = normalizeLabel(el.textContent ?? '');
    // 只认短标签：长文本是正文段落，不可能是折叠标题
    if (!text || text.length > 24) continue;
    if (!THINKING_LABEL.test(text)) continue;
    const box = containerOf(el, root);
    if (!box) continue;
    if (out.some((b) => b === box || b.contains(box))) continue;
    // 已经收了一个包含它的外层容器，就不必再收里层
    for (let i = out.length - 1; i >= 0; i--) {
      if (box.contains(out[i]!)) out.splice(i, 1);
    }
    out.push(box);
    if (out.length >= limit) break;
  }
  return out;
}
