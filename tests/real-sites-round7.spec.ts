/**
 * 第七轮真实快照回归（2026-11-25 22:54 用户导出）。
 *
 * 两个症状：
 *
 *  1. 文心一言「批量仍然没用：无法打开会话」：侧边栏 3 行 `id / href` 全空、
 *     `clickable: true`，连**当前打开的这一条**也报失败。说明点根本没被识别成
 *     「切过去了」—— 高亮挂在行内的一层壳上（严格判定看不出来），而点当前这条
 *     本来就不会跳转，于是白等 3 秒判失败。另外真点起来时，事件是按
 *     `el.click()` 打的：坐标全 0、`detail = 0`、目标永远是行容器本身，
 *     站点把 onClick 挂在标题 <span> 上时永远收不到。
 *  2. ChatGPT「仍旧不全」：`[data-conversation-role]` 两轮快照分别是 20 和 6，
 *     说明消息是**按需挂载**的。翻屏读取器锁的是「父容器 + 同标签的直接子节点」，
 *     标签一旦埋得深一点，每屏都读成空 —— 翻屏等于白翻，只剩最下面几轮。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { getAdapter } from '@/utils/adapters/registry';
import type { AdapterContext } from '@/utils/adapters/types';
import { clickRow, rowCopies } from '@/utils/adapters/sidebar';

const openOk = (r: boolean | { ok: boolean }): boolean => (typeof r === 'boolean' ? r : r.ok);

function makeCtx(doc: Document, href: string): AdapterContext {
  return {
    doc,
    url: new URL(href),
    signal: new AbortController().signal,
    log: () => undefined,
    sleep: async () => undefined,
    waitFor: async (predicate) => predicate(),
  };
}

const WENXIN_URL = 'https://wenxin.baidu.com/search/11753122297034778690?enter_type=sidebar_dialog';

afterEach(() => {
  history.replaceState(null, '', '/');
  document.title = '';
});

/** 文心侧边栏：行上没有 id/链接，高亮挂在行内的一层壳上 */
const WENXIN_SIDEBAR = `
  <aside class="sidebar">
    <div class="chat-history-time-item">
      <div class="chat-history-item"><span class="history-chat-title">你是免费的吗</span></div>
      <div class="chat-history-item"><div class="item-shell active"><span class="history-chat-title">我测试一下 项目分享.docx 等2个文件</span></div></div>
      <div class="chat-history-item"><span class="history-chat-title">你好，我怎么没印象我用过你</span></div>
    </div>
  </aside>
  <div class="_content-area_1ozo5_9">
    <div class="chat-qa-container" data-qa-pair-id="0" data-lid="11753122297034778690">
      <div class="_question-wrapper_1ozo5_49"><div class="text">我测试一下</div></div>
      <div class="conversation-flow-answer-container">
        <div class="history-answer-box"><p>两份内容我都读到了，图片和文档都看完了。</p></div>
      </div>
    </div>
  </div>`;

describe('文心一言：批量「无法打开会话」', () => {
  it('当前会话的高亮挂在行内壳上时，直接算已打开（不再白点一次）', async () => {
    document.body.innerHTML = WENXIN_SIDEBAR;
    const adapter = getAdapter('wenxin')!;
    let clicks = 0;
    for (const row of Array.from(document.querySelectorAll('.chat-history-item'))) {
      row.addEventListener('click', () => {
        clicks++;
      });
    }

    const ok = openOk(
      await adapter.openConversation!(makeCtx(document, WENXIN_URL), {
        remoteId: 't:abc123',
        title: '我测试一下 项目分享.docx 等2个文件',
        ordinal: 1,
      }),
    );

    expect(ok).toBe(true);
    expect(clicks).toBe(0);
  });

  it('onClick 挂在标题 <span> 上时也能点到（事件要打在标题上，不是行容器）', async () => {
    document.body.innerHTML = WENXIN_SIDEBAR;
    const title = document.querySelectorAll('.history-chat-title')[0]!;
    title.addEventListener('click', () => {
      history.pushState(null, '', '/search/9049122031989083869?enter_type=sidebar_dialog');
    });

    const adapter = getAdapter('wenxin')!;
    const ok = openOk(
      await adapter.openConversation!(makeCtx(document, WENXIN_URL), {
        remoteId: 't:def456',
        title: '你是免费的吗',
        ordinal: 0,
      }),
    );

    expect(ok).toBe(true);
    expect(location.pathname).toBe('/search/9049122031989083869');
  });

  it('侧边栏有多个同构副本时，能找到同一行的其它副本', () => {
    document.body.innerHTML = `
      <aside class="sidebar">
        <div class="chat-history-time-item">
          <div class="chat-history-item"><span>你是免费的吗</span></div>
        </div>
        <div class="chat-history-time-item">
          <div class="chat-history-item"><span>你是免费的吗</span></div>
        </div>
      </aside>`;
    const first = document.querySelectorAll('.chat-history-item')[0]!;
    const copies = rowCopies(first);
    expect(copies).toHaveLength(2);
    expect(copies[1]).not.toBe(first);
  });

  it('合成点击带上真实坐标和 detail=1（按坐标判位置的站点才认）', () => {
    document.body.innerHTML = `<div class="row"><span class="title">测试会话</span></div>`;
    const row = document.querySelector('.row') as HTMLElement;
    const title = document.querySelector('.title')!;
    // 造一个「有布局」的环境：jsdom 默认全是 0 尺寸，会走降级分支
    row.getBoundingClientRect = () =>
      ({ left: 10, top: 20, width: 120, height: 24, right: 130, bottom: 44 }) as DOMRect;
    (document as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint =
      () => title;

    let detail = -1;
    let clientX = -1;
    let targetTag = '';
    title.addEventListener('click', (e) => {
      const me = e as MouseEvent;
      detail = me.detail;
      clientX = me.clientX;
      targetTag = (e.target as Element).tagName;
    });

    clickRow(row);

    expect(detail).toBe(1);
    expect(clientX).toBeGreaterThan(0);
    expect(targetTag).toBe('SPAN');
  });
});

/** ChatGPT 新版：每轮一个壳，读屏标签埋在壳里的 h4，消息区是虚拟列表 */
function mountChatGptList(texts: string[], windowSize = 2): HTMLElement {
  document.body.innerHTML = '<main><div id="list"></div></main>';
  const list = document.getElementById('list')!;
  const H = 120;
  let top = (texts.length - windowSize) * H;

  const render = () => {
    const start = Math.max(0, Math.min(texts.length - windowSize, Math.floor(top / H)));
    list.innerHTML = texts
      .slice(start, start + windowSize)
      .map((t, i) => {
        const role = (start + i) % 2 === 0 ? 'user' : 'assistant';
        return `<article class="turn">
            <div class="turn-shell">
              <h4 class="sr-only" data-conversation-role="${role}">${role === 'user' ? '你说：' : 'ChatGPT 说：'}</h4>
              <div class="markdown">${t}</div>
            </div>
          </article>`;
      })
      .join('');
  };

  Object.defineProperty(list, 'clientHeight', { configurable: true, value: windowSize * H });
  Object.defineProperty(list, 'scrollHeight', { configurable: true, get: () => texts.length * H });
  Object.defineProperty(list, 'scrollTop', {
    configurable: true,
    get: () => top,
    set: (v: number) => {
      top = v;
      render();
    },
  });

  render();
  return list;
}

describe('ChatGPT：消息按需挂载时也能采全', () => {
  it('读屏标签埋在壳里 + 虚拟列表，翻屏后拿到全部消息', async () => {
    const texts = [
      '第一问问的是什么内容呢，这是一句比较长的提问，长度够用。',
      '第一答，回答内容也挺长的，说明白一点，别太短，够识别就行。',
      '第二问问的是什么内容呢，这也是一句比较长的提问，长度够用。',
      '第二答，回答内容也挺长的，说明白一点，别太短，够识别就行。',
      '第三问问的是什么内容呢，这还是一句比较长的提问，长度够用。',
      '第三答，回答内容也挺长的，说明白一点，别太短，够识别就行。',
    ];
    mountChatGptList(texts, 2);

    const adapter = getAdapter('chatgpt')!;
    const raw = await adapter.parseConversation!(
      makeCtx(document, 'https://chatgpt.com/c/6b068cb6-ac9c-83e8-a6ae-b0f7cb026c27'),
    );

    expect(raw).toBeTruthy();
    const got = raw!.turns.map((t) => t.content.replace(/\s+/g, ''));
    expect(got.length).toBeGreaterThanOrEqual(6);
    for (const t of texts) {
      expect(got.some((g) => g.includes(t.replace(/\s+/g, '').slice(0, 12)))).toBe(true);
    }
    // 角色不能全被读屏标题带跑
    expect(raw!.turns[0]!.role).toBe('user');
    expect(raw!.turns[0]!.content).not.toContain('你说：');
  });
});
