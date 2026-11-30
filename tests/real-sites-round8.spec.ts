/**
 * 第八轮：ChatGPT 长会话「抓不全」。
 *
 * 真实页面的两层结构（2026-11 快照）：
 *  - 滚动容器是 `div.scrollContainer-xxx.thread-scroll-container`，**不在**适配器配置里
 *    （配置写的是 `#thread` / `main` / `react-scroll-to-bottom`，全都命不中）；
 *  - 每条消息的容器离滚动容器有十几层包装，旧代码只往上走 12 层就放弃，
 *    于是「找不到滚动容器 → 只读一遍 → 只导出当前挂载的 6 条」。
 *
 * 这里用「嵌套 18 层 + 滚到顶才插入更早消息」复现，验证能翻完整个会话。
 */
import { describe, expect, it } from 'vitest';
import { ADAPTERS } from '@/utils/adapters/registry';
import type { AdapterContext } from '@/utils/adapters/types';

const chatgpt = ADAPTERS.chatgpt;

function makeCtx(doc: Document, href = 'https://chatgpt.com/c/6b068cb6-ac9c-83e8-a6ae-b0f7cb026c27'): AdapterContext {
  return {
    doc,
    url: new URL(href),
    signal: new AbortController().signal,
    log: () => undefined,
    sleep: async () => undefined,
    waitFor: async (predicate) => predicate(),
  };
}

/** 每条消息外面裹 depth 层 div，模拟 ChatGPT 的深层包装 */
function messageHtml(role: 'user' | 'assistant', text: string, depth = 18): string {
  const open = '<div class="d-wrap">'.repeat(depth);
  const close = '</div>'.repeat(depth);
  const label = role === 'user' ? '你说：' : 'ChatGPT 说：';
  return `${open}<article class="d-msg"><h4 data-conversation-role="${role}" class="sr-only">${label}</h4><div class="markdown"><p>${text}</p></div></article>${close}`;
}

interface Harness {
  scroller: HTMLElement;
  loaded: () => string[];
}

/**
 * 挂一个「滚到顶才加载更早消息」的线程。
 * ChatGPT 的表现：scroller 里只有一个内容容器，更早的消息不在 DOM 里。
 */
function mountThread(all: string[], initial: number, perLoad = 2, depth = 18): Harness {
  document.body.innerHTML = `<main><div class="scrollContainer-fG6qEo thread-scroll-container"></div></main>`;
  const scroller = document.querySelector('.thread-scroll-container') as HTMLElement;
  let loaded = all.slice(-initial);
  const H = 200;
  const viewport = 2;
  let top = (loaded.length - viewport) * H;

  const render = () => {
    scroller.innerHTML = `<div class="thread-body">${loaded
      .map((t, i) => messageHtml(i % 2 === 0 ? 'user' : 'assistant', t, depth))
      .join('')}</div>`;
  };

  Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: viewport * H });
  Object.defineProperty(scroller, 'scrollHeight', {
    configurable: true,
    get: () => loaded.length * H,
  });
  Object.defineProperty(scroller, 'scrollTop', {
    configurable: true,
    get: () => top,
    set: (v: number) => {
      top = Math.max(0, Math.min(v, Math.max(0, loaded.length * H - viewport * H)));
      if (top <= 0) {
        const missing = all.length - loaded.length;
        if (missing > 0) {
          const take = Math.min(perLoad, missing);
          const from = all.length - loaded.length - take;
          loaded = [...all.slice(Math.max(0, from), all.length - loaded.length), ...loaded];
          top = Math.min(take * H, Math.max(0, loaded.length * H - viewport * H));
        }
      }
      render();
    },
  });

  // 真实页面里 overflow-y 是 auto；jsdom 不解析 class，显式给上
  scroller.style.overflowY = 'auto';
  render();
  return { scroller, loaded: () => [...loaded] };
}

describe('ChatGPT · 深层包装 + 懒加载', () => {
  it('滚动容器被十几层包装挡住时，仍然翻到顶、把全部消息采全', async () => {
    const all = [
      '我想先问第一个问题：这件事具体应该从哪里开始做，需要准备哪些材料？',
      '第一件事可以这样开始：先列一份清单，把材料按顺序摆好，然后一步步处理。',
      '那第二个问题：如果中间遇到卡住的地方，应该先停下来还是继续往下做？',
      '遇到卡住的地方先记下来，不要停太久，把能做的部分做完再回头统一处理。',
      '第三个问题：整个过程大概需要多长时间，有没有可以并行处理的部分？',
      '整体大概两到三天，其中整理材料和处理细节这两步可以同时进行，能省一半时间。',
      '最后一个问题：做完之后需要怎么检查，才能确认没有漏掉东西？',
      '最后对照清单逐条核对，重点看顺序有没有乱、数量对不对，再整体通读一遍。',
    ];
    mountThread(all, 4);

    const raw = await chatgpt.parseConversation!(makeCtx(document));
    expect(raw?.turns.map((t) => t.content.trim())).toEqual(all);
    expect(raw?.turns.map((t) => t.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
      'user',
      'assistant',
      'user',
      'assistant',
    ]);
    expect(raw?.partial).toBeFalsy();
  });

  it('包装层数更多（30 层）时也不会退化成单遍解析', async () => {
    const all = [
      '甲：这个方案的第一步到底是什么，能不能用一句话说清楚它的目标？',
      '甲答：第一步是把现有的资料全部整理成一份清单，目标是先看清手里有什么。',
      '乙：整理清单的时候需要注意哪些细节，才不会漏掉重要的内容？',
      '乙答：按时间和来源两个维度分别标记，遇到重复的只保留最新最完整的那一份。',
      '丙：全部整理完之后，接下来应该先做哪一件，优先级怎么判断？',
      '丙答：先做影响面最大的那件，其余按依赖关系排，被别的任务卡住的往后放。',
    ];
    mountThread(all, 4, 2, 30);

    const raw = await chatgpt.parseConversation!(makeCtx(document));
    expect(raw?.turns.map((t) => t.content.trim())).toEqual(all);
  });

  it('页面快照能报出滚动容器与「翻到顶多出几条」', async () => {
    const all = [
      '一：请把这件事的背景先讲一遍，我需要知道前因后果才能判断下一步。',
      '二：背景是这样的，前面发生过两次类似的情况，最后都因为准备不足而中止。',
      '三：那这次准备阶段具体要做哪些事，能不能列成一个可以照着做的清单？',
      '四：清单分成三部分：资料准备、人员确认、时间排期，每一部分都有明确的产出。',
      '五：如果时间排期和人员安排冲突了，应该优先保哪一边，理由是什么？',
      '六：优先保人员安排，因为人是不可替换的，时间可以挪，人一走整件事就得重来。',
    ];
    mountThread(all, 4);

    const probe = await chatgpt.probe!(makeCtx(document));
    expect(probe.turns.count).toBe(4);
    expect(probe.scrollProbe).toBeTruthy();
    expect(probe.scrollProbe!.after).toBeGreaterThan(probe.scrollProbe!.before);
    expect(probe.scrollProbe!.cls).toContain('thread-scroll-container');
  });
});
