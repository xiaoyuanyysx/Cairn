/**
 * 侧边栏行识别（千问 PC 这类 Tailwind + div 侧边栏）
 *
 * 真实 DOM 片段来自用户抓的千问侧边栏：条目是 div[data-session-id]，
 * 没有 <a href>、没有稳定类名，标题在 .text-ellipsis 里。
 */
import { describe, expect, it } from 'vitest';
import { ADAPTERS } from '@/utils/adapters/registry';
import {
  activeRow,
  cleanRowTitle,
  collectRows,
  isNewChatHref,
  isNewChatRowTitle,
  isNonChatRowTitle,
  isRowActive,
  rowIdOf,
  rowTimeOf,
} from '@/utils/adapters/sidebar';
import type { AdapterContext } from '@/utils/adapters/types';

/** 适配器可能只返回布尔值，也可能带上「为什么没打开」——测试只关心 ok */
const openOk = (r: boolean | { ok: boolean }): boolean => (typeof r === 'boolean' ? r : r.ok);

const SID = '9af6ac3d6ba748cc8fe1233faef135fc';

/** 用户贴的真实结构（含嵌套的「更多」按钮，按钮上也有 data-session-id） */
function sidebarHtml(): string {
  return `
  <nav>
    <div data-session-id="${SID}" data-session-active="true" data-session-switch-target="normal"
         class="group relative flex justify-between py-[0.375rem] pl-3 items-center cursor-pointer rounded-8 h-9">
      <div class="flex space-x-1 items-center text-primary flex-1 min-w-0">
        <div class="text-ellipsis whitespace-nowrap overflow-hidden text-base-secondary text-sm font-400 text-title-attachment font-500">BYOK概念定义</div>
      </div>
      <button type="button" data-session-id="${SID}" aria-haspopup="menu"><span>…</span></button>
    </div>
    <div data-session-id="c1b2d3e4f50617283940a1b2c3d4e5f6" class="group relative flex justify-between py-[0.375rem] pl-3 items-center cursor-pointer">
      <div class="text-ellipsis whitespace-nowrap overflow-hidden text-title-attachment">如何写周报</div>
      <button type="button" data-session-id="c1b2d3e4f50617283940a1b2c3d4e5f6" aria-haspopup="menu"><span>…</span></button>
    </div>
  </nav>`;
}

function makeDoc(html: string): Document {
  document.body.innerHTML = html;
  return document;
}

function makeCtx(doc: Document, href = 'https://www.qianwen.com/'): AdapterContext {
  return {
    doc,
    url: new URL(href),
    signal: new AbortController().signal,
    log: () => undefined,
    sleep: async () => undefined,
    waitFor: async (predicate) => predicate(),
  };
}

const qianwen = ADAPTERS.qianwen;

describe('sidebar · 行上的时间', () => {
  const NOW = new Date(2026, 10, 28, 20, 0, 0); // 2026-11-28 20:00 本地

  function timeOf(html: string): string | undefined {
    document.body.innerHTML = `<nav><div data-session-id="s1">${html}</div></nav>`;
    const node = document.querySelector('[data-session-id]')!;
    return rowTimeOf(node, NOW);
  }

  it('<time datetime> 优先：只要日期，别把时区算进去', () => {
    expect(timeOf('<div class="t">聊天</div><time datetime="2025-11-20T10:30:00Z">x</time>')).toBe(
      '2025-11-20',
    );
  });

  it('整行就是日期：昨天 / 前天 / N天前 换算成具体日期', () => {
    expect(timeOf('<div>昨天</div>')).toBe('2026-11-27');
    expect(timeOf('<div>前天</div>')).toBe('2026-11-26');
    expect(timeOf('<div>3天前</div>')).toBe('2026-11-25');
  });

  it('「11月20日」按今年算；比今天还晚就算去年', () => {
    expect(timeOf('<div>11月20日</div>')).toBe('2026-11-20');
    expect(timeOf('<div>12月31日</div>')).toBe('2025-12-31');
  });

  it('会话标题里带日期不会被当成时间', () => {
    expect(timeOf('<div>帮我改一下 11月20日 的稿子</div>')).toBeUndefined();
  });

  /** 各站点写法差别很大，漏一种就等于「日期还是采集时间」 */
  it('标题和时间挤在同一行（行尾那一段是时间）', () => {
    expect(timeOf('<div>BYOK概念定义 昨天</div>')).toBe('2026-11-27');
    expect(timeOf('<div>季度复盘 11-20</div>')).toBe('2026-11-20');
    expect(timeOf('<div>周报整理 10:30</div>')).toMatch(/^2026-11-28T10:30:00/);
  });

  it('相对时间：分钟/小时前带时分，天/周前只到日', () => {
    expect(timeOf('<div>3小时前</div>')).toMatch(/^2026-11-28T17:00:00/);
    expect(timeOf('<div>1 分钟前</div>')).toMatch(/^2026-11-28T19:59:00/);
    expect(timeOf('<div>刚刚</div>')).toMatch(/^2026-11-28T20:00:00/);
    expect(timeOf('<div>2周前</div>')).toBe('2026-11-14');
  });

  it('周X 指最近的那个周X（今天是周六）', () => {
    expect(timeOf('<div>周一</div>')).toBe('2026-11-23');
    expect(timeOf('<div>星期六</div>')).toBe('2026-11-28');
  });

  it('「昨天 10:30」「11月20日 08:05」保留时分', () => {
    expect(timeOf('<div>昨天 10:30</div>')).toMatch(/^2026-11-27T10:30:00/);
    expect(timeOf('<div>11月20日 08:05</div>')).toMatch(/^2026-11-20T08:05:00/);
    expect(timeOf('<div>2025-03-04 09:00</div>')).toMatch(/^2025-03-04T09:00:00/);
  });

  it('属性上的时间：data-time / time[datetime] / 悬停 title', () => {
    expect(timeOf('<div data-time="2026-11-10">聊天</div>')).toBe('2026-11-10');
    expect(timeOf('<span title="2026-11-09 12:00">聊天</span>')).toBe('2026-11-09');
    // title 里只是「提到了日期」时不能算时间
    expect(timeOf('<span title="2026-11-09 的会议记录">聊天</span>')).toBeUndefined();
    expect(timeOf('<span title="更多">聊天</span>')).toBeUndefined();
  });

  it('命中的节点只包住标题、时间在行容器里也能读到', () => {
    document.body.innerHTML = `
      <nav>
        <div class="row">
          <a href="/chat/aaaa1111">打包方案</a>
          <span>昨天</span>
        </div>
      </nav>`;
    const a = document.querySelector('a')!;
    expect(rowTimeOf(a, NOW)).toBe('2026-11-27');
  });
});

describe('sidebar · 行识别', () => {
  it('把 div[data-session-id] 当成会话条目，标题取 .text-ellipsis', () => {
    const doc = makeDoc(sidebarHtml());
    const rows = collectRows(doc, { listSelectors: [] });

    expect(rows).toHaveLength(2);
    expect(rows[0]!.id).toBe(SID);
    expect(rows[0]!.title).toBe('BYOK概念定义');
    expect(rows[0]!.href).toBe('');
    expect(rows[1]!.title).toBe('如何写周报');
  });

  it('嵌套的「更多」按钮不会被算成第二条', () => {
    const doc = makeDoc(sidebarHtml());
    const rows = collectRows(doc, { listSelectors: [] });
    expect(rows.filter((r) => r.id === SID)).toHaveLength(1);
  });

  it('识别选中行', () => {
    const doc = makeDoc(sidebarHtml());
    const row = activeRow(doc, { listSelectors: [] });
    expect(row?.id).toBe(SID);
    expect(row?.title).toBe('BYOK概念定义');
    expect(isRowActive(row?.node)).toBe(true);
  });

  it('从行上/depth≤2 祖先取 id，容器级节点不误判', () => {
    const doc = makeDoc(sidebarHtml());
    const titleEl = doc.querySelector('.text-ellipsis')!;
    expect(rowIdOf(titleEl)).toBe(SID);
  });

  it('标题清洗：去掉时间与操作按钮文案', () => {
    expect(cleanRowTitle('  周报整理\n12:30  ')).toBe('周报整理');
    expect(cleanRowTitle('BYOK概念定义\n更多\n删除')).toBe('BYOK概念定义');
    expect(cleanRowTitle('置顶')).toBe('置顶'); // 全是 junk 时保留原文，避免整条丢失
    // 时间和标题挤在同一行：行尾那段时间不能留在标题里
    expect(cleanRowTitle('BYOK概念定义 昨天')).toBe('BYOK概念定义');
    expect(cleanRowTitle('季度复盘 11-20')).toBe('季度复盘');
    expect(cleanRowTitle('12:30')).toBe('12:30');
    // 标题自己就带日期、但不是行尾那一段：不动它
    expect(cleanRowTitle('11月20日 的稿子')).toBe('11月20日 的稿子');
  });
});

describe('qianwen 适配器 · 侧边栏列表与打开', () => {
  it('listConversations 返回 sid:xxx 而不是 0 条', async () => {
    const doc = makeDoc(sidebarHtml());
    const res = await qianwen.listConversations!(makeCtx(doc), { max: 50 });
    expect(res.items).toHaveLength(2);
    expect(res.items[0]).toMatchObject({ remoteId: `sid:${SID}`, title: 'BYOK概念定义' });
    expect(res.items[0]!.url).toBeUndefined();
  });

  it('已经停在该会话（行高亮）时直接返回 true，不再点一次', async () => {
    const doc = makeDoc(`${sidebarHtml()}
      <main><div data-message-author-role="user">你好</div></main>`);
    let clicked = 0;
    doc.querySelector(`[data-session-id="${SID}"]`)!.addEventListener('click', () => {
      clicked += 1;
    });

    const ok = await qianwen.openConversation!(makeCtx(doc), {
      remoteId: `sid:${SID}`,
      title: 'BYOK概念定义',
    });
    expect(openOk(ok as never)).toBe(true);
    expect(clicked).toBe(0);
  });

  it('按标题找到行并点击，用「行变高亮」判定切换成功（URL 不变也算成功）', async () => {
    const doc = makeDoc(`${sidebarHtml()}
      <main><div data-message-author-role="user">旧会话内容</div></main>`);

    const target = [...doc.querySelectorAll('[data-session-id]')].find(
      (n) => rowIdOf(n) === 'c1b2d3e4f50617283940a1b2c3d4e5f6' && n.tagName === 'DIV',
    )!;
    // 模拟 React：点击后把选中态挪到这一行，并渲染新消息
    target.addEventListener('click', () => {
      doc.querySelector(`[data-session-id="${SID}"]`)!.removeAttribute('data-session-active');
      target.setAttribute('data-session-active', 'true');
      const main = doc.querySelector('main')!;
      main.textContent = '新会话内容';
    });

    const ok = await qianwen.openConversation!(makeCtx(doc), {
      remoteId: 'sid:c1b2d3e4f50617283940a1b2c3d4e5f6',
      title: '如何写周报',
    });
    expect(openOk(ok as never)).toBe(true);
    expect(target.hasAttribute('data-session-active')).toBe(true);
  });

  it('标题被截断时也能匹配到行', async () => {
    const doc = makeDoc(sidebarHtml());
    const ok = await qianwen.openConversation!(makeCtx(doc), {
      remoteId: 't:unknown',
      title: '如何写周报…',
    });
    // 行本身没有高亮，点击后也不会变（jsdom 无 React），所以这里只验证「找到了行 → 真的点了」
    expect(openOk(ok as never)).toBe(false); // 没有变化信号 → 交给 jobRunner 的导航兜底
    expect(doc.querySelector('[data-session-active]')?.getAttribute('data-session-id')).toBe(SID);
  });
});

describe('sidebar · 非会话条目（通知中心/服务通知）', () => {
  /** 豆包线上结构：服务通知跟对话同级，也是 conversation-list-v2-item */
  function doubaoHtml(): string {
    return `
      <aside>
        <div data-testid="conversation-list-v2-item" data-conversation-id="38448357431783938">
          <span class="block whitespace-nowrap">卡通厕所纸巾架设计</span>
        </div>
        <div data-testid="conversation-list-v2-item" data-conversation-id="38448357431783999">
          <span class="block whitespace-nowrap">服务通知</span>
        </div>
        <div data-testid="conversation-list-v2-item" data-conversation-id="38448357431783940">
          <span class="block whitespace-nowrap">服务通知怎么关闭</span>
        </div>
      </aside>`;
  }

  it('标题是「服务通知」的行被丢弃，用户自己的近似标题保留', () => {
    const doc = makeDoc(doubaoHtml());
    const rows = collectRows(doc, {
      listSelectors: ['div[data-testid="conversation-list-v2-item"]'],
      listTitleSelectors: ['span.block.whitespace-nowrap'],
    });
    expect(rows.map((r) => r.title)).toEqual(['卡通厕所纸巾架设计', '服务通知怎么关闭']);
  });

  it('带未读数的标题也认', () => {
    expect(isNonChatRowTitle('服务通知 3')).toBe(true);
    expect(isNonChatRowTitle('服务通知(3)')).toBe(true);
    expect(isNonChatRowTitle('服务通知 3条未读')).toBe(true);
    expect(isNonChatRowTitle('通知中心')).toBe(true);
    expect(isNonChatRowTitle('服务通知怎么关闭')).toBe(false);
    expect(isNonChatRowTitle('通知中心设计稿')).toBe(false);
  });

  it('标题不典型时，靠 testid / 链接路径也能认出来', () => {
    const doc = makeDoc(`
      <aside>
        <div data-testid="conversation-list-v2-item" data-conversation-id="38448357431783938">
          <span>卡通厕所纸巾架设计</span>
        </div>
        <div data-testid="notice-center-entry" data-conversation-id="38448357431783941">
          <span>抖音商城订单</span>
        </div>
        <a href="/notification/list">我的消息</a>
      </aside>`);
    const rows = collectRows(doc, {
      listSelectors: [],
      listTitleSelectors: ['span'],
    });
    expect(rows.map((r) => r.title)).toEqual(['卡通厕所纸巾架设计']);
  });

  it('豆包 listConversations 不再把服务通知当成一个会话', async () => {
    const doc = makeDoc(doubaoHtml());
    const res = await ADAPTERS.doubao.listConversations!(makeCtx(doc, 'https://www.doubao.com/chat/'), {
      max: 50,
    });
    expect(res.items.map((i) => i.title)).toEqual(['卡通厕所纸巾架设计', '服务通知怎么关闭']);
  });
});

describe('sidebar · 不误判', () => {
  it('聊天区里的 data-session-id（消息容器）不会被当成侧边栏条目', () => {
    const doc = makeDoc(`
      <aside>
        <a href="/chat/aaaa1111">第一条</a>
        <a href="/chat/bbbb2222">第二条</a>
      </aside>
      <main>
        <div data-session-id="m1"><div data-message-author-role="user">很长的提问</div></div>
        <div data-session-id="m2"><div data-message-author-role="assistant">更长的回答</div></div>
      </main>`);

    const rows = collectRows(doc, { listSelectors: ['aside a[href]'] });
    expect(rows.map((r) => r.title)).toEqual(['第一条', '第二条']);
    expect(rows.every((r) => r.href.includes('/chat/'))).toBe(true);
  });

  it('零散的 data-session-id（不共享列表祖先）也不采信', () => {
    const doc = makeDoc(`
      <div data-session-id="s1">单条会话</div>
      <div><section><article><div data-session-id="s2">正文里的 id</div></article></section></div>`);
    expect(collectRows(doc, { listSelectors: [] })).toHaveLength(0);
  });
});

describe('qianwen 适配器 · 消息解析（data-message-*）', () => {
  it('消息区没有时间戳时，用侧边栏行上的日期当 lastMessageAt', async () => {
    const doc = makeDoc(`
      <nav>
        <div data-session-id="s1" data-session-active="true">
          <div class="text-ellipsis">打包方案</div>
          <div>2025-03-04</div>
        </div>
        <div data-session-id="s2">
          <div class="text-ellipsis">另一个对话</div>
          <div>2025-01-02</div>
        </div>
      </nav>
      <main><div data-message-author-role="user">hi</div></main>`);

    const raw = await qianwen.parseConversation!(makeCtx(doc, 'https://www.qianwen.com/'));
    expect(raw?.lastMessageAt).toBe('2025-03-04');
  });

  it('用 data-message-id + data-message-role 定位消息并保序合并', async () => {
    const doc = makeDoc(`${sidebarHtml()}
      <main>
        <div data-message-id="1" data-message-role="user"><div class="markdown">什么是 BYOK？</div></div>
        <div data-message-id="2" data-message-role="assistant"><div class="markdown">Bring Your Own Key。</div></div>
      </main>`);

    const raw = await qianwen.parseConversation!(makeCtx(doc, 'https://www.qianwen.com/'));
    expect(raw?.turns.map((t) => t.role)).toEqual(['user', 'assistant']);
    expect(raw?.turns[1]!.content).toContain('Bring Your Own Key');
  });
});

describe('qianwen 适配器 · 会话身份', () => {
  it('URL 不带会话 id 时用高亮行的 data-session-id，标题取行标题', async () => {
    const doc = makeDoc(`${sidebarHtml()}
      <main><div data-message-author-role="user">BYOK 是什么意思</div></main>`);

    const raw = await qianwen.parseConversation!(makeCtx(doc, 'https://www.qianwen.com/'));
    expect(raw?.remoteId).toBe(`sid:${SID}`);
    expect(raw?.remoteIdSource).toBe('dom');
    expect(raw?.title).toBe('BYOK概念定义');
    expect(raw?.turns).toHaveLength(1);
  });

  it('URL 自带会话 id 时以 URL 为准（跨端稳定）', async () => {
    const doc = makeDoc(`${sidebarHtml()}
      <main><div data-message-author-role="user">hi</div></main>`);
    const raw = await qianwen.parseConversation!(
      makeCtx(doc, 'https://www.qianwen.com/chat/abcdef123456'),
    );
    expect(raw?.remoteId).toBe('abcdef123456');
    expect(raw?.remoteIdSource).toBe('url');
  });
});

/**
 * 「新建对话」入口：跟会话行同组件、同 class，只差文案。
 * 被当成会话后，批量采集一打开就是空白新会话（而且它通常排在最前面，
 * 于是看起来像「批量抓取总在抓新建对话」）。
 */
describe('sidebar · 新建对话入口不是会话', () => {
  it('标题整串匹配，带快捷键也认；真会话标题不误伤', () => {
    expect(isNewChatRowTitle('新建对话')).toBe(true);
    expect(isNewChatRowTitle('新对话')).toBe(true);
    expect(isNewChatRowTitle('新建对话 Ctrl+K')).toBe(true);
    expect(isNewChatRowTitle('New chat')).toBe(true);
    expect(isNewChatRowTitle('新建对话按钮在哪')).toBe(false);
    expect(isNewChatRowTitle('新对话的风格设计')).toBe(false);
  });

  it('只指向新建页的链接也能认出来（图标化、没有文字时靠 href）', () => {
    expect(isNewChatHref('http://localhost:3000/chat')).toBe(true);
    expect(isNewChatHref('http://localhost:3000/chat/new')).toBe(true);
    expect(isNewChatHref('http://localhost:3000/chat/bot')).toBe(true);
    expect(isNewChatHref('http://localhost:3000/chat/1a20d238-6e82-86c3-8000-096dd042992c')).toBe(false);
  });

  it('collectRows 输出里不含新建对话行', () => {
    const doc = makeDoc(`
      <aside>
        <a href="/chat"><span>新建对话</span></a>
        <a href="/chat/aaa111bbb222"><span>预算怎么按投入产出比排</span></a>
        <a href="/chat/dddeeefff333"><span>三个方案的工期对比</span></a>
      </aside>`);
    const rows = collectRows(doc, { listSelectors: ['aside a[href]'], listTitleSelectors: ['span'] });
    expect(rows.map((r) => r.title)).toEqual(['预算怎么按投入产出比排', '三个方案的工期对比']);
  });
});
