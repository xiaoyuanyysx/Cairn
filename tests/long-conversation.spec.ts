/**
 * 长对话导出完整性（虚拟列表翻屏累积）
 *
 * 线上表现：一个 100 多条的 DeepSeek 会话，导出的 md 只有最后一屏。
 * 原因不是选择器，而是翻屏：早期逻辑写死「最多翻 8/12 屏」，
 * 而一屏装几条完全取决于单条消息多高 —— 长回答一屏可能只有一条。
 *
 * 这里用一个可控的虚拟列表复现：只有窗口内的项在 DOM 里，scrollTop 变化就重渲染。
 */
import { describe, expect, it, vi } from 'vitest';
import { ADAPTERS } from '@/utils/adapters/registry';
import { createHeuristicAdapter, joinNoOverlap } from '@/utils/adapters/heuristic';
import type { AdapterContext } from '@/utils/adapters/types';
import { MODEL_HINTS, ROLE_HINTS, ROLE_SELECTORS, SELECTORS } from '@/utils/adapters/deepseek/selectors';

const deepseek = ADAPTERS.deepseek;

/** 与 deepseek/index.ts 同配置，便于在用例里改翻屏上限 */
const DEEPSEEK_CFG = {
  id: 'deepseek' as const,
  version: 3,
  displayName: 'DeepSeek',
  hosts: ['chat.deepseek.com'],
  remoteIdFromUrl: (url: URL) => url.pathname.match(/\/a\/chat\/s\/([A-Za-z0-9_-]{6,})/)?.[1] ?? null,
  messageSelectors: SELECTORS.message,
  userSelectors: ROLE_SELECTORS.user,
  assistantSelectors: [...ROLE_SELECTORS.assistant, '[class*="assistant"]'],
  roleClassHints: ROLE_HINTS,
  contentSelectors: SELECTORS.content,
  thinkingSelectors: SELECTORS.thinking,
  modelHints: MODEL_HINTS,
};

function makeCtx(doc: Document): AdapterContext {
  return {
    doc,
    url: new URL('https://chat.deepseek.com/a/chat/s/69aec8f1-df89-4527-83f7-343e0cd09b2f'),
    signal: new AbortController().signal,
    log: () => undefined,
    sleep: async () => undefined,
    waitFor: async (predicate) => predicate(),
  };
}

interface ListOpts {
  /** 每条消息的高度（px），可单独指定某条特别高 */
  heights: number[];
  /** 可视高度 */
  viewport: number;
  /** 虚拟列表一次挂载几条 */
  windowItems: number;
  /** 初始停在哪个 scrollTop（模拟用户停在半截回看旧消息） */
  initialTop?: number;
  /**
   * 每向上翻一屏，所有项的序号整体 +N。
   * 这是线上真实行为：虚拟列表向上 prepend 更早的消息后，已有项的
   * `data-virtual-list-item-key` 会顺移，同一条消息下次扫到就是新 key。
   */
  renumberPerScroll?: number;
}

/**
 * 搭一个虚拟列表：scrollTop 一变就按窗口重渲染。
 * 每两条一轮问答（奇数条=提问，偶数条=回答），key 从 1 开始，和 DeepSeek 一致。
 */
function mountVirtualList(opts: ListOpts): { container: HTMLElement; scrollTo: (v: number) => void } {
  const { heights, viewport, windowItems, initialTop, renumberPerScroll } = opts;
  const total = heights.length;
  const tops: number[] = [];
  let acc = 0;
  for (const h of heights) {
    tops.push(acc);
    acc += h;
  }
  const scrollHeight = acc;

  document.body.innerHTML = '<div id="scroller" class="ds-virtual-list" style="overflow-y: auto"></div>';
  const container = document.getElementById('scroller') as HTMLElement;
  let top = initialTop ?? Math.max(0, scrollHeight - viewport);
  let keyOffset = 0;

  const render = () => {
    // 找第一条「底部还没滚出视口」的项
    let start = 0;
    for (let i = 0; i < total; i++) {
      if ((tops[i] ?? 0) + (heights[i] ?? 0) > top) {
        start = i;
        break;
      }
      start = i;
    }
    const count = Math.max(1, windowItems);
    const slice = Array.from({ length: Math.min(count, total - start) }, (_, i) => start + i);
    container.innerHTML = slice
      .map((n) => {
        const isUser = n % 2 === 0;
        return `<div data-virtual-list-item-key="${n + 1 + keyOffset}">
          <div class="ds-message">
            ${
              isUser
                ? `<div class="ds-collapsible-text"><div>问题-${n + 1}：这是用户提问的第 ${n + 1} 条消息，用来验证翻屏采集</div></div>`
                : `<div class="ds-markdown ds-assistant-message-main-content"><p>答案-${n + 1}：这是模型回答的第 ${n + 1} 条消息，内容够长才会走内容级判重</p></div>`
            }
          </div>
        </div>`;
      })
      .join('');
  };

  Object.defineProperty(container, 'clientHeight', { configurable: true, value: viewport });
  Object.defineProperty(container, 'scrollHeight', { configurable: true, get: () => scrollHeight });
  Object.defineProperty(container, 'scrollTop', {
    configurable: true,
    get: () => top,
    set: (v: number) => {
      const next = Math.max(0, Math.min(scrollHeight - viewport, v));
      if (renumberPerScroll && next < top) keyOffset += renumberPerScroll;
      top = next;
      render();
    },
  });

  render();
  return {
    container,
    scrollTo: (v: number) => {
      top = v;
      render();
    },
  };
}

const range = (n: number, h: number | ((i: number) => number)): number[] =>
  Array.from({ length: n }, (_, i) => (typeof h === 'number' ? h : h(i)));

describe('长对话 · 翻屏累积', () => {
  it('40 条高消息的会话能全部导出（一屏只装一条也不会被屏数上限截断）', async () => {
    mountVirtualList({ heights: range(40, 900), viewport: 900, windowItems: 2 });
    const raw = (await deepseek.parseConversation(makeCtx(document)))!;

    expect(raw.turns).toHaveLength(40);
    expect(raw.turns[0]!.content).toContain('问题-1');
    expect(raw.turns[1]!.content).toContain('答案-2');
    expect(raw.turns[38]!.content).toContain('问题-39');
    expect(raw.turns[39]!.content).toContain('答案-40');
    expect(raw.partial).toBeFalsy();
  });

  it('中间有一条比屏幕高十几倍的回答时，它上面的消息也不会丢', async () => {
    const heights = range(30, (i) => (i === 19 ? 9000 : 700));
    mountVirtualList({ heights, viewport: 800, windowItems: 2 });
    const raw = (await deepseek.parseConversation(makeCtx(document)))!;

    expect(raw.turns).toHaveLength(30);
    // 那条超长回答本身、以及它更早的消息都要在
    expect(raw.turns[19]!.content).toContain('答案-20');
    expect(raw.turns[0]!.content).toContain('问题-1');
  });

  it('打开时停在半截（用户回看旧消息），下面最新那截也不能漏', async () => {
    // 初始 scrollTop 只有 1100（共 2400）：老逻辑从这里往上翻，
    // 1100 以下的消息一条都拿不到
    mountVirtualList({ heights: range(24, 100), viewport: 200, windowItems: 3, initialTop: 1100 });
    const raw = (await deepseek.parseConversation(makeCtx(document)))!;

    expect(raw.turns).toHaveLength(24);
    expect(raw.turns[23]!.content).toContain('答案-24');
    expect(raw.turns[0]!.content).toContain('问题-1');
  });

  it('翻屏被屏数上限掐断时标记 partial，不冒充完整会话', async () => {
    mountVirtualList({ heights: range(40, 900), viewport: 900, windowItems: 2 });
    // 把上限压到 2 屏，等价于「翻到一半被掐断」
    const limited = createHeuristicAdapter({ ...DEEPSEEK_CFG, maxScrollSteps: 2 });
    const raw = (await limited.parseConversation!(makeCtx(document)))!;
    expect(raw.turns.length).toBeLessThan(40);
    expect(raw.partial).toBe(true);
  });

  it('不设时间预算：翻屏耗掉好几分钟也照样导完，不会半路收工', async () => {
    // 120 条 × 一屏一条 ≈ 100+ 次翻屏。每次 sleep 让系统时钟前进 2s，
    // 累计远超当年 60s 的预算：只要还能往上翻，就必须继续翻到顶。
    const clock = { now: 1_760_000_000_000 };
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => clock.now);
    try {
      mountVirtualList({ heights: range(120, 700), viewport: 700, windowItems: 2 });
      const ctx = makeCtx(document);
      ctx.sleep = async () => {
        clock.now += 2_000;
      };
      const raw = (await deepseek.parseConversation(ctx))!;

      expect(clock.now - 1_760_000_000_000).toBeGreaterThan(60_000);
      expect(raw.turns).toHaveLength(120);
      expect(raw.turns[0]!.content).toContain('问题-1');
      expect(raw.turns[119]!.content).toContain('答案-120');
      expect(raw.partial).toBeFalsy();
    } finally {
      spy.mockRestore();
    }
  });

  /**
   * 线上表现：长对话导出的 md，前半段正常，后半段整段复读一遍。
   *
   * 原因是 `data-virtual-list-item-key` 并非稳定的消息 id，而是列表项序号：
   * 往上 prepend 更早的消息后，已有项的序号会整体顺移。只按 key 去重就会
   * 把「同一批消息」以新 key 再收一遍。
   */
  it('列表项序号整体顺移时，同一批消息不会被当成新消息再收一遍', async () => {
    mountVirtualList({
      heights: range(40, 900),
      viewport: 900,
      windowItems: 2,
      renumberPerScroll: 500,
    });
    const raw = (await deepseek.parseConversation(makeCtx(document)))!;

    expect(raw.turns).toHaveLength(40);
    const contents = raw.turns.map((t) => t.content.trim());
    expect(new Set(contents).size).toBe(contents.length);
    // 顺序仍是从早到晚
    expect(raw.turns[0]!.content).toContain('问题-1');
    expect(raw.turns[39]!.content).toContain('答案-40');
  });

  it('同一条回答分两次采到（先片段后完整）时，保留完整版且不重复', async () => {
    const full = 'A'.repeat(200) + '中间段落'.repeat(20) + 'B'.repeat(200);
    const tail = '中间段落'.repeat(20) + 'B'.repeat(200);

    expect(joinNoOverlap(tail, full)).toBe(full); // 后到的更完整 → 取完整版
    expect(joinNoOverlap(full, tail)).toBe(full); // 后到的只是片段 → 丢掉片段
    expect(joinNoOverlap(full, full)).toBe(full); // 完全一样 → 不叠加
  });
});
