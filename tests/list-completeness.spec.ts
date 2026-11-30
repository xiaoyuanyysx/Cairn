/**
 * 全量清单的完整性（DeepSeek「上千条会话只抓到一百多条」）
 *
 * 真实场景：DeepSeek 的侧边栏是虚拟列表 —— 一屏只挂十几行，往下滚才渲染下一窗口。
 * 以前 listFromSidebar 用 `container.scrollTop = container.scrollHeight` 一步跳到底，
 * 只能看到**最后那一屏**；分页站点则只来得及加载一页，于是清单停在首屏几十条，
 * 全量导出自然只有一百多条。
 *
 * 这里用「窗口渲染」的假列表复现该结构：scrollTop 一变只渲染对应窗口的行。
 * 修复前这个用例只会拿到首屏 + 末屏（远少于 300），修复后必须一条不差。
 */
import { describe, expect, it } from 'vitest';
import { ADAPTERS } from '@/utils/adapters/registry';
import type { AdapterContext } from '@/utils/adapters/types';

const ROW_H = 36;
const VIEW_H = 360; // 一屏 10 行

function makeCtx(doc: Document, href = 'https://chat.deepseek.com/a/chat/s/aaaaaaaa-1111'): AdapterContext {
  return {
    doc,
    url: new URL(href),
    signal: new AbortController().signal,
    log: () => undefined,
    sleep: async () => undefined,
    waitFor: async (predicate) => predicate(),
  };
}

/** 侧边栏虚拟列表：DOM 里始终只有「当前窗口」的那十几行 */
function makeVirtualSidebar(total: number): {
  doc: Document;
  scrollTopOf: () => number;
  /** 一共写了几次 scrollTop（用来断言「没有偷偷把侧栏翻一遍」） */
  writes: () => number;
} {
  document.body.innerHTML = `<div class="history"><div id="rows"></div></div>`;
  const doc = document;
  const scroller = doc.querySelector('.history') as HTMLElement;
  const list = doc.querySelector('#rows') as HTMLElement;
  const scrollHeight = total * ROW_H + 8;
  let top = 0;
  let writes = 0;

  const render = () => {
    const first = Math.floor(top / ROW_H);
    const count = Math.ceil(VIEW_H / ROW_H) + 2;
    list.innerHTML = Array.from({ length: Math.min(count, total - first) }, (_, k) => {
      const n = first + k;
      const id = `conv${String(n).padStart(4, '0')}-uuid`;
      return `<a href="/a/chat/s/${id}"><span class="title">会话 ${n}</span></a>`;
    }).join('');
  };
  render();

  Object.defineProperty(scroller, 'scrollHeight', { get: () => scrollHeight, configurable: true });
  Object.defineProperty(scroller, 'clientHeight', { get: () => VIEW_H, configurable: true });
  Object.defineProperty(scroller, 'scrollTop', {
    get: () => top,
    set: (v: number) => {
      writes += 1;
      top = Math.max(0, Math.min(v, scrollHeight - VIEW_H));
      render();
    },
    configurable: true,
  });

  return { doc, scrollTopOf: () => top, writes: () => writes };
}

describe('全量清单 · 侧边栏虚拟列表', () => {
  it('上千条会话的列表要全部列出（不能只拿到首屏/末屏）', async () => {
    const total = 320;
    const { doc } = makeVirtualSidebar(total);
    const res = await ADAPTERS.deepseek.listConversations!(makeCtx(doc), { max: 2000 });

    expect(res.items).toHaveLength(total);
    // 一条不能重：中间窗口如果被整段跳过，条数会明显偏少
    expect(new Set(res.items.map((i) => i.remoteId)).size).toBe(total);
    // 顺序必须跟侧边栏一致（按位置拼接，不能倒序或乱序）
    expect(res.items[0]!.title).toBe('会话 0');
    expect(res.items[total - 1]!.title).toBe(`会话 ${total - 1}`);
    // 每行都应能反推会话地址（批量采集靠它核对「打开的是不是这一条」）
    expect(res.items.every((i) => i.url?.includes('/a/chat/s/'))).toBe(true);
    // 滚到底就是「全量了」，不能再报 hasMore（否则任务消息会一直提示「可能还有更早的」）
    expect(res.hasMore).toBe(false);
    // 320 条虚拟列表要逐屏走完；并行跑全量测试时 CPU 紧张，5s 默认超时太紧
  }, 20_000);

  it('max 生效：只要 20 条时不滚到底，省时间', async () => {
    const { doc } = makeVirtualSidebar(320);
    const res = await ADAPTERS.deepseek.listConversations!(makeCtx(doc), { max: 20 });
    expect(res.items).toHaveLength(20);
    expect(res.hasMore).toBe(true);
  });

  it('列表本身完整可见（容器滚不动）时正常返回，不会卡住', async () => {
    document.body.innerHTML = `
      <div class="history">
        <a href="/a/chat/s/aaaaaa-1111"><span class="title">第一条</span></a>
        <a href="/a/chat/s/bbbbbb-2222"><span class="title">第二条</span></a>
      </div>`;
    const res = await ADAPTERS.deepseek.listConversations!(makeCtx(document), { max: 2000 });
    expect(res.items.map((i) => i.title)).toEqual(['第一条', '第二条']);
    expect(res.hasMore).toBe(false);
  });
});

describe('长列表 · 打开会话不再把侧栏翻一遍', () => {
  const openOk = (r: boolean | { ok: boolean }): boolean => (typeof r === 'boolean' ? r : r.ok);

  it('目标行不在当前窗口时立刻放弃点击，交给上层按会话地址直达', async () => {
    const { doc, writes } = makeVirtualSidebar(200);
    const r = await ADAPTERS.deepseek.openConversation!(makeCtx(doc), {
      remoteId: 'conv0150-uuid',
      title: '会话 150',
      url: 'https://chat.deepseek.com/a/chat/s/conv0150-uuid',
      ordinal: 150,
    });

    expect(openOk(r)).toBe(false);
    expect(String((r as { reason?: string }).reason)).toContain('直达');
    // 关键：一次都没滚动。以前这里会「跳回顶部 → 往下扫 6 屏」，一千条会话就是
    // 一千次这样的空转，用户看到的就是「一直在遍历侧边栏」
    expect(writes()).toBe(0);
  });

  it('目标行就在当前窗口时照常点击', async () => {
    const { doc } = makeVirtualSidebar(200);
    let clicked = 0;
    doc.querySelectorAll('a[href]').forEach((a) => {
      a.addEventListener('click', (e) => {
        e.preventDefault();
        clicked += 1;
      });
    });

    await ADAPTERS.deepseek.openConversation!(makeCtx(doc), {
      remoteId: 'conv0003-uuid',
      title: '会话 3',
      url: 'https://chat.deepseek.com/a/chat/s/conv0003-uuid',
    });
    expect(clicked).toBeGreaterThan(0);
  });
});
