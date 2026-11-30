/**
 * hash 路由 / 栏目名标题 / 纯文件名附件 / 「假滚动容器」的回归。
 *
 * 用户报告（2026-11，第二轮）：
 *  1. 文心一言：标题全叫「对话历史」，页面抓不全，批量能跑但抓不到东西
 *  2. 智谱清言：用户名仍然是标题
 *  3. 讯飞星火：批量抓到「技能连接器」标签栏；能抓图片抓不到文件
 *  4. ima / MiniMax：未解析到会话列表（页面里没有会话链接）
 *  5. ChatGPT：只能抓几句话；导出页面快照「后台响应超时」
 *
 * 根因都在「页面身份」上：
 *  - 会话 id 在 hash / query 里，只读 pathname 就永远是同一个会话；
 *  - 侧边栏栏目名（对话历史）被当成标题；
 *  - 两个 `#/chat/x`、`#/chat/y` 的 href 去掉 hash 后相同 → 去重成一条；
 *  - 滚动容器「高度溢出但滚不动」，翻屏第一轮就判「到顶」。
 */
import { describe, expect, it } from 'vitest';
import { ADAPTERS } from '@/utils/adapters/registry';
import { createHeuristicAdapter, type HeuristicConfig } from '@/utils/adapters/heuristic';
import { collectRows, convIdFromAnywhere, isNonChatRow, routeKeyOf } from '@/utils/adapters/sidebar';
import type { AdapterContext } from '@/utils/adapters/types';

function makeCtx(doc: Document, href = 'https://ima.qq.com/'): AdapterContext {
  return {
    doc,
    url: new URL(href),
    signal: new AbortController().signal,
    log: () => undefined,
    sleep: async () => undefined,
    waitFor: async (predicate) => predicate(),
  };
}

function cfgOf(over: Partial<HeuristicConfig>): HeuristicConfig {
  return {
    id: 'ima',
    version: 1,
    displayName: 'ima',
    hosts: ['ima.qq.com'],
    messageSelectors: [],
    ...over,
  };
}

const msg = (role: 'user' | 'assistant', text: string) =>
  `<div class="m" data-r="${role}"><div class="body">${text}</div></div>`;

describe('会话身份：hash / query 路由', () => {
  it('convIdFromAnywhere 认 pathname、hash 路由和 chatId 查询参数', () => {
    expect(convIdFromAnywhere(new URL('https://site.com/chat/abc123def'))).toBe('abc123def');
    expect(convIdFromAnywhere(new URL('https://site.com/#/chat/abc123def'))).toBe('abc123def');
    expect(convIdFromAnywhere(new URL('https://site.com/#!/conversation/abc123def'))).toBe('abc123def');
    expect(convIdFromAnywhere(new URL('https://site.com/?chatId=abc123def'))).toBe('abc123def');
    expect(convIdFromAnywhere(new URL('https://site.com/#/chat?chatId=abc123def'))).toBe('abc123def');
    // 固定路由词 / 锚点不是会话 id
    expect(convIdFromAnywhere(new URL('https://site.com/chat/new'))).toBeNull();
    expect(convIdFromAnywhere(new URL('https://site.com/#top'))).toBeNull();
    expect(convIdFromAnywhere(new URL('https://site.com/'))).toBeNull();
  });

  it('两条 hash 会话的「页面身份」不同（以前去掉 # 后全一样，去重成一条）', () => {
    const a = routeKeyOf('https://site.com/#/chat/abc123def');
    const b = routeKeyOf('https://site.com/#/chat/xyz987uvw');
    expect(a).not.toBe(b);
    // 追踪参数不影响身份
    expect(routeKeyOf('https://site.com/chat/abc123def?from=history')).toBe(
      routeKeyOf('https://site.com/chat/abc123def'),
    );
  });

  it('hash 路由侧边栏能认出全部会话，而不是只剩一条', () => {
    document.body.innerHTML = `
      <div class="app">
        <nav class="side">
          <a href="#/chat/abc123def"><span>预算怎么按投入产出比排序</span></a>
          <a href="#/chat/xyz987uvw"><span>三个方案的工期对比</span></a>
          <a href="#/chat/qqq111rrr"><span>风险点怎么提前识别</span></a>
        </nav>
      </div>`;

    const rows = collectRows(document, {
      listSelectors: ['nav a[href]'],
      listTitleSelectors: ['span'],
      pageUrl: new URL('https://ima.qq.com/#/chat/abc123def'),
    });
    expect(rows.length).toBe(3);
    expect(new Set(rows.map((r) => r.href)).size).toBe(3);
  });

  it('批量清单里 hash 会话各自拿到独立 remoteId', async () => {
    const adapter = createHeuristicAdapter(
      cfgOf({
        messageSelectors: ['.m'],
        roleAttrs: ['data-r'],
        contentSelectors: ['.body'],
        listSelectors: ['nav a[href]'],
        listTitleSelectors: ['span'],
        remoteIdFromUrl: (u) => /\/(?:main|chat)\/([A-Za-z0-9_-]{6,})/.exec(u.pathname)?.[1] ?? null,
        strictRemoteId: true,
      }),
    );
    document.body.innerHTML = `
      <nav>
        <a href="#/chat/abc123def"><span>预算怎么按投入产出比排序</span></a>
        <a href="#/chat/xyz987uvw"><span>三个方案的工期对比</span></a>
      </nav>
      <div class="list">${msg('user', '预算怎么排')}${msg('assistant', '按 ROI。')}</div>`;

    const listed = await adapter.listConversations!(makeCtx(document, 'https://ima.qq.com/#/chat/abc123def'), {
      max: 20,
    });
    expect(listed.items.map((i) => i.remoteId)).toEqual(['abc123def', 'xyz987uvw']);
  });
});

describe('标题：栏目名不是会话标题', () => {
  it('侧边栏 h1「对话历史」不会被当成标题（文心一言）', async () => {
    const adapter = createHeuristicAdapter(
      cfgOf({
        id: 'wenxin',
        displayName: '文心一言',
        hosts: ['yiyan.baidu.com'],
        messageSelectors: ['.m'],
        roleAttrs: ['data-r'],
        contentSelectors: ['.body'],
        titleSelectors: ['h1'],
        listSelectors: ['aside a[href]'],
      }),
    );
    document.title = '文心一言';
    document.body.innerHTML = `
      <aside class="side">
        <h1>对话历史</h1>
        <a href="/chat/aaabbbccc111"><span>预算怎么按投入产出比排序</span></a>
      </aside>
      <div class="list">
        ${msg('user', '这份合同里的违约条款风险大吗')}
        ${msg('assistant', '需要看违约金比例。')}
      </div>`;

    const raw = await adapter.parseConversation!(makeCtx(document, 'https://yiyan.baidu.com/chat/aaabbbccc111'));
    expect(raw!.title).toBe('这份合同里的违约条款风险大吗');
    expect(raw!.title).not.toBe('对话历史');
  });

  it('「最近对话」这类分组标题即使被配置选中也会被换掉', async () => {
    const adapter = createHeuristicAdapter(
      cfgOf({
        id: 'minimax',
        displayName: 'MiniMax',
        messageSelectors: ['.m'],
        roleAttrs: ['data-r'],
        contentSelectors: ['.body'],
        titleSelectors: ['[class*="title"]'],
      }),
    );
    document.title = 'MiniMax Agent';
    document.body.innerHTML = `
      <div class="sidebar"><div class="title">最近对话</div></div>
      <div class="list">
        ${msg('user', '帮我把这段代码改成 TypeScript')}
        ${msg('assistant', '好的，先补类型。')}
      </div>`;

    const raw = await adapter.parseConversation!(makeCtx(document, 'https://minimaxi.com/chat'));
    expect(raw!.title).toBe('帮我把这段代码改成 TypeScript');
  });

  it('侧边栏底部的用户名不会被当成标题（智谱清言）', async () => {
    const adapter = createHeuristicAdapter(
      cfgOf({
        id: 'chatglm',
        displayName: '智谱清言',
        messageSelectors: ['.m'],
        roleAttrs: ['data-r'],
        contentSelectors: ['.body'],
        titleSelectors: ['[class*="name"]'],
        listSelectors: ['nav a[href]', 'nav [role="button"]'],
        listTitleSelectors: ['span'],
      }),
    );
    document.title = '智谱清言';
    document.body.innerHTML = `
      <nav class="side">
        <a href="/main/aaabbbccc111"><span>预算怎么按投入产出比排序</span></a>
        <a href="/main/dddeeefff222"><span>三个方案的工期对比</span></a>
        <div class="user-name" data-active="true"><span>张三</span></div>
      </nav>
      <div class="list">
        ${msg('user', '这份合同里的违约条款风险大吗')}
        ${msg('assistant', '需要看违约金比例。')}
      </div>`;

    const raw = await adapter.parseConversation!(makeCtx(document, 'https://chatglm.cn/main/aaabbbccc111'));
    expect(raw!.title).toBe('这份合同里的违约条款风险大吗');
    expect(raw!.title).not.toBe('张三');
  });
});

describe('侧边栏：功能区标签栏不是会话', () => {
  it('「技能连接器」「定时任务」被丢掉，真会话保留', () => {
    const el = (text: string, href = '') => {
      const d = document.createElement('div');
      d.innerHTML = href ? `<a href="${href}"><span>${text}</span></a>` : `<span>${text}</span>`;
      return d;
    };
    expect(isNonChatRow(el('技能连接器', '/skills'), '技能连接器')).toBe(true);
    expect(isNonChatRow(el('定时任务', '/tasks'), '定时任务')).toBe(true);
    expect(isNonChatRow(el('插件中心', '/plugins'), '插件中心')).toBe(true);
    expect(isNonChatRow(el('技能连接器怎么用'), '技能连接器怎么用')).toBe(false);
    expect(isNonChatRow(el('三个方案的工期对比', '/chat/abc123def'), '三个方案的工期对比')).toBe(false);
  });
});

describe('附件：纯文件名块（讯飞星火）', () => {
  it('可点的「需求文档.docx」能收成附件；正文里顺口提到的文件名不算', async () => {
    const adapter = createHeuristicAdapter(
      cfgOf({
        id: 'xinghuo',
        displayName: '讯飞星火',
        messageSelectors: ['.m'],
        roleAttrs: ['data-r'],
        contentSelectors: ['.body'],
      }),
    );
    document.title = '讯飞星火';
    document.body.innerHTML = `
      <div class="list">
        ${msg('user', '这两个文件帮我对比一下')}
        <div class="m" data-r="assistant">
          <div class="body">
            <div role="button" class="attach-chip"><span>需求文档.docx</span></div>
            <div role="button" class="attach-chip"><span>报价单.xlsx（32KB）</span></div>
            <p>对比结论写在正文里，参考 旧的报价单.pdf 也可以。</p>
          </div>
        </div>
      </div>`;

    const raw = await adapter.parseConversation!(makeCtx(document, 'https://xinghuo.xfyun.cn/desk'));
    const names = (raw!.turns[1]!.attachments ?? []).map((a) => a.name);
    expect(names).toContain('需求文档.docx');
    expect(names).toContain('报价单.xlsx');
    // 正文里提到、但不可点的文件名不能当附件
    expect(names.some((n) => n.includes('旧的报价单'))).toBe(false);
  });
});

describe('翻屏：高度溢出但滚不动的容器不能当滚动容器', () => {
  it('外层真滚动容器被选中，整段对话都采到（ChatGPT 只抓几句话）', async () => {
    const adapter = ADAPTERS.deepseek;
    document.body.innerHTML = '<main><div class="scroller"><div class="fake"></div></div></main>';
    const scroller = document.querySelector('.scroller') as HTMLElement;
    const fake = document.querySelector('.fake') as HTMLElement;

    const total = 5;
    let top = (total - 2) * 100;

    const render = () => {
      const start = Math.max(0, Math.min(total - 2, Math.round(top / 100)));
      fake.innerHTML = Array.from(
        { length: 2 },
        (_, k) => `<div class="ds-message" data-role="${(start + k) % 2 === 0 ? 'user' : 'assistant'}">
            <div class="markdown">内容-${start + k + 1}</div>
          </div>`,
      ).join('');
    };

    // 外层：真的能滚，滚它就重渲染
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 200 });
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => total * 100 });
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => top,
      set: (v: number) => {
        top = v;
        render();
      },
    });

    // 内层：高度溢出（content-visibility 那种），但 scrollTop 是死的
    Object.defineProperty(fake, 'clientHeight', { configurable: true, value: 200 });
    Object.defineProperty(fake, 'scrollHeight', { configurable: true, get: () => total * 100 });
    Object.defineProperty(fake, 'scrollTop', { configurable: true, get: () => 0, set: () => undefined });

    render();

    const raw = await adapter.parseConversation!(makeCtx(document, 'https://chat.deepseek.com/a/chat/s/abc123def'));
    expect(raw?.turns).toHaveLength(5);
    expect(new Set(raw?.turns.map((t) => t.content.trim())).size).toBe(5);
  });
});

describe('排障快照：轻量解析 + 结构诊断', () => {
  it('快照不翻屏（只解析当前一屏），并带上 iframe / 标题候选 / 候选组', async () => {
    const adapter = createHeuristicAdapter(
      cfgOf({
        messageSelectors: ['.m'],
        roleAttrs: ['data-r'],
        contentSelectors: ['.body'],
        titleSelectors: ['h1'],
      }),
    );
    document.title = 'ima';
    document.body.innerHTML = `
      <div class="app">
        <aside><h1>对话历史</h1></aside>
        <div class="list">${msg('user', '第一问')}${msg('assistant', '第一答')}</div>
        <iframe src="/inner"></iframe>
      </div>`;

    const probe = await adapter.probe!(makeCtx(document, 'https://ima.qq.com/'));
    expect(probe.turns.count).toBe(2);
    expect(probe.frames?.length).toBe(1);
    expect(probe.titleCandidates?.some((t) => t.text === '对话历史' && t.chrome)).toBe(true);
    expect(Array.isArray(probe.groups)).toBe(true);
    expect(Array.isArray(probe.sidebar.candidates)).toBe(true);
  });
});
