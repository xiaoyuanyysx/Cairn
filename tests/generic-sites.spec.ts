/**
 * 通用站点（文心一言 / 智谱 / 讯飞星火 / ima / MiniMax）的采集修复回归。
 *
 * 用户报告（2026-11）：
 *  1. 文心一言批量全部失败：「未能打开目标会话，已跳过（可能停在新建对话页）」
 *  2. 智谱清言把**用户名**识别成标题，只有一个对话，新抓的覆盖旧的
 *  3. 讯飞星火标题是「讯飞星火-懂你的ai助手」，同样覆盖；批量抓到「定时任务」；
 *     能抓图片但抓不到文件
 *  4. ima 单抓把侧边栏也抓进去，层次很乱；批量打不开
 *  5. MiniMax 同智谱，还会把「置顶」当成会话
 *
 * 共性根因只有三条：
 *  - 会话身份（remoteId）落在「固定路由词 / 站点名」上 → 每条会话同一个 id → 覆盖
 *  - 侧边栏只认出 1 条（导航项、分组标题被当成会话）→ 只有一个对话
 *  - 正文选择器命中外层容器 → 侧边栏混进正文
 */
import { describe, expect, it } from 'vitest';
import { createHeuristicAdapter, idLooksOpaque, type HeuristicConfig } from '@/utils/adapters/heuristic';
import { collectRows, isNonChatRow } from '@/utils/adapters/sidebar';
import type { AdapterContext } from '@/utils/adapters/types';

function makeCtx(doc: Document, href = 'https://chatglm.cn/main/alltoolsdetail'): AdapterContext {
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
    id: 'chatglm',
    version: 1,
    displayName: '智谱清言',
    hosts: ['chatglm.cn'],
    messageSelectors: [],
    ...over,
  };
}

const msg = (role: 'user' | 'assistant', text: string) =>
  `<div class="m" data-r="${role}"><div class="body">${text}</div></div>`;

describe('会话身份：固定路由词不能当 remoteId', () => {
  it('idLooksOpaque 只接受「像随机 id」的段', () => {
    // 真实 id
    expect(idLooksOpaque('8b7df1c2a9')).toBe(true);
    expect(idLooksOpaque('1a20d238-6e82-86c3-8000-096dd042992c')).toBe(true);
    expect(idLooksOpaque('cm_9f8e7d6c5b')).toBe(true);
    // 固定路由词：整站共用一个值 → 会话互相覆盖
    expect(idLooksOpaque('alltoolsdetail')).toBe(false);
    expect(idLooksOpaque('desk')).toBe(false);
    expect(idLooksOpaque('new')).toBe(false);
    expect(idLooksOpaque('conversations')).toBe(false);
  });

  it('URL 是 /main/alltoolsdetail 时，不再把 alltoolsdetail 当会话 id', async () => {
    const adapter = createHeuristicAdapter(
      cfgOf({
        messageSelectors: ['.m'],
        roleAttrs: ['data-r'],
        contentSelectors: ['.body'],
        remoteIdFromUrl: (u) => /\/(?:main|chat)\/([A-Za-z0-9_-]{6,})/.exec(u.pathname)?.[1] ?? null,
        strictRemoteId: true,
      }),
    );
    document.title = '智谱清言';
    document.body.innerHTML = `<div class="list">${msg('user', '帮我写一份周报')}${msg('assistant', '好的，先给结论。')}</div>`;

    const raw = await adapter.parseConversation!(makeCtx(document));
    expect(raw!.remoteId).not.toBe('alltoolsdetail');
    // 拿不到 URL id 就退回「标题 / 首问」身份
    expect(raw!.remoteId).toMatch(/^t:/);
  });

  it('两个不同会话（URL 相同、首问不同）不会共用 remoteId', async () => {
    const adapter = createHeuristicAdapter(
      cfgOf({
        messageSelectors: ['.m'],
        roleAttrs: ['data-r'],
        contentSelectors: ['.body'],
        remoteIdFromUrl: () => 'alltoolsdetail',
        strictRemoteId: true,
      }),
    );
    document.title = '智谱清言';

    document.body.innerHTML = `<div class="list">${msg('user', '预算怎么按投入产出比排序')}${msg('assistant', '先算 ROI。')}</div>`;
    const a = await adapter.parseConversation!(makeCtx(document));

    document.body.innerHTML = `<div class="list">${msg('user', '三个方案的工期怎么对比')}${msg('assistant', '列甘特图。')}</div>`;
    const b = await adapter.parseConversation!(makeCtx(document));

    expect(a!.remoteId).not.toBe(b!.remoteId);
    expect(a!.title).not.toBe(b!.title);
  });
});

describe('标题：站点名 / 口号不是会话标题', () => {
  it('「讯飞星火-懂你的ai助手」换成首轮提问（它同时决定 remoteId）', async () => {
    const adapter = createHeuristicAdapter(
      cfgOf({
        id: 'xinghuo',
        displayName: '讯飞星火',
        hosts: ['xinghuo.xfyun.cn'],
        messageSelectors: ['.m'],
        roleAttrs: ['data-r'],
        contentSelectors: ['.body'],
      }),
    );
    document.title = '讯飞星火-懂你的ai助手';
    document.body.innerHTML = `
      <div class="list">
        ${msg('user', '这份合同里的违约条款风险大吗')}
        ${msg('assistant', '需要看违约金比例。')}
      </div>`;

    const raw = await adapter.parseConversation!(makeCtx(document, 'https://xinghuo.xfyun.cn/desk'));
    expect(raw!.title).toBe('这份合同里的违约条款风险大吗');
    expect(raw!.title).not.toContain('懂你的');
  });

  it('用户自己写的标题不会被替换（哪怕以站点名开头）', async () => {
    const adapter = createHeuristicAdapter(
      cfgOf({
        id: 'xinghuo',
        displayName: '讯飞星火',
        messageSelectors: ['.m'],
        roleAttrs: ['data-r'],
        contentSelectors: ['.body'],
        listSelectors: ['a[href*="/chat/"]'],
        listTitleSelectors: ['span'],
      }),
    );
    document.title = '讯飞星火-懂你的ai助手';
    document.body.innerHTML = `
      <nav>
        <a href="/chat/aaabbbccc111" aria-current="page"><span>讯飞星火 使用技巧</span></a>
        <a href="/chat/dddeeefff222"><span>合同风险怎么查</span></a>
      </nav>
      <div class="list">
        ${msg('user', '随便问问')}
        ${msg('assistant', '好的。')}
      </div>`;

    const raw = await adapter.parseConversation!(makeCtx(document, 'https://xinghuo.xfyun.cn/chat/aaabbbccc111'));
    expect(raw!.title).toBe('讯飞星火 使用技巧');
  });
});

describe('侧边栏：分组标题与功能区入口不是会话', () => {
  it('「置顶」「定时任务」「设置」整串命中就丢', () => {
    const make = (text: string) => {
      const el = document.createElement('div');
      el.textContent = text;
      return el;
    };
    expect(isNonChatRow(make('置顶'), '置顶')).toBe(true);
    expect(isNonChatRow(make('今天'), '今天')).toBe(true);
    expect(isNonChatRow(make('定时任务'), '定时任务')).toBe(true);
    expect(isNonChatRow(make('设置'), '设置')).toBe(true);
    // 真实会话标题（带内容）不误伤
    expect(isNonChatRow(make('置顶是什么意思'), '置顶是什么意思')).toBe(false);
    expect(isNonChatRow(make('定时任务怎么写 cron'), '定时任务怎么写 cron')).toBe(false);
  });

  it('带会话 id 的「任务」行不误杀（真会话标题恰好叫任务）', () => {
    const row = document.createElement('div');
    row.innerHTML = `<a href="/chat/aaabbbccc111"><span>任务</span></a>`;
    expect(isNonChatRow(row, '任务')).toBe(false);
  });

  it('配置只认出 1 条导航链接时，补跑结构兜底把会话列表捞回来', () => {
    document.body.innerHTML = `
      <div class="app">
        <nav class="x9f2a-side">
          <a href="/settings"><span>设置</span></a>
          <div class="x9f2a-list">
            <div class="x9f2a-row" role="button"><span>预算怎么按投入产出比排序</span></div>
            <div class="x9f2a-row" role="button"><span>三个方案的工期对比</span></div>
            <div class="x9f2a-row" role="button"><span>风险点怎么提前识别</span></div>
          </div>
        </nav>
      </div>`;

    const rows = collectRows(document, {
      listSelectors: ['nav a[href]'],
      listTitleSelectors: ['span'],
      pageUrl: new URL('https://chatglm.cn/main/alltoolsdetail'),
    });
    const titles = rows.map((r) => r.title);
    expect(titles).toContain('预算怎么按投入产出比排序');
    expect(titles).toContain('三个方案的工期对比');
    expect(titles).not.toContain('设置');
  });
});

describe('正文：别把侧边栏一起抓进去', () => {
  it('消息容器里裹着 nav 时，正文只剩回答', async () => {
    const adapter = createHeuristicAdapter(
      cfgOf({
        id: 'ima',
        displayName: 'ima',
        messageSelectors: ['.m'],
        roleAttrs: ['data-r'],
      }),
    );
    const long = '这是一段很长的回答正文，用来确认剔掉页面框架之后内容仍然保留。'.repeat(6);
    document.title = 'ima';
    document.body.innerHTML = `
      <div class="list">
        <div class="m" data-r="assistant">
          <nav class="sidebar"><a href="/chat/1">历史会话一</a><a href="/chat/2">历史会话二</a></nav>
          <div class="answer">${long}</div>
        </div>
      </div>`;

    const raw = await adapter.parseConversation!(makeCtx(document, 'https://ima.qq.com/'));
    const content = raw!.turns[0]!.content;
    expect(content).toContain('这是一段很长的回答正文');
    expect(content).not.toContain('历史会话一');
  });
});

describe('附件：按扩展名认文件链接（讯飞星火）', () => {
  it('普通 <a href="...xlsx"> 也能收成附件', async () => {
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
        ${msg('user', '这是需求文档，帮我看看')}
        <div class="m" data-r="assistant">
          <div class="body">
            <a href="/files/需求说明.xlsx">需求说明.xlsx</a>
            <a href="/files/报价单.docx">报价单.docx</a>
            <a href="https://example.com/about">关于我们</a>
          </div>
        </div>
      </div>`;

    const raw = await adapter.parseConversation!(makeCtx(document, 'https://xinghuo.xfyun.cn/desk'));
    const names = (raw!.turns[1]!.attachments ?? []).map((a) => a.name);
    expect(names).toContain('需求说明.xlsx');
    expect(names).toContain('报价单.docx');
    expect(names.some((n) => n.includes('关于我们'))).toBe(false);
  });
});

describe('账号行：用户名不是会话', () => {
  it('侧边栏底部的账号名不会被当成一条会话（智谱清言）', () => {
    document.body.innerHTML = `
      <div class="app">
        <nav class="x9f2a-side">
          <div class="x9f2a-list">
            <div class="x9f2a-row"><span>预算怎么按投入产出比排序</span></div>
            <div class="x9f2a-row"><span>三个方案的工期对比</span></div>
          </div>
          <div class="x9f2a-user" role="button">
            <span class="x9f2a-user-name">张三</span>
          </div>
        </nav>
      </div>`;

    const rows = collectRows(document, {
      listSelectors: ['nav [role="button"], nav [class*="row"]'],
      listTitleSelectors: ['span'],
    });
    const titles = rows.map((r) => r.title);
    expect(titles).toContain('预算怎么按投入产出比排序');
    expect(titles).not.toContain('张三');
  });
});

describe('单轮会话：不能被结构自愈换成侧边栏', () => {
  it('页面只有一条消息、侧边栏有好几条链接时，仍然采消息', async () => {
    const adapter = createHeuristicAdapter(
      cfgOf({
        id: 'ima',
        displayName: 'ima',
        messageSelectors: ['.msg-item'],
        roleAttrs: ['data-r'],
      }),
    );
    document.title = 'ima';
    document.body.innerHTML = `
      <nav class="side">
        <a href="/chat/aaabbbccc111">历史会话一</a>
        <a href="/chat/dddeeefff222">历史会话二</a>
        <a href="/chat/ggghhhiii333">历史会话三</a>
      </nav>
      <div class="thread">
        <div class="msg-item" data-r="assistant">
          <div class="body">这是唯一一条回答，内容不长但确实是回答。</div>
        </div>
      </div>`;

    const raw = await adapter.parseConversation!(makeCtx(document, 'https://ima.qq.com/'));
    expect(raw!.turns).toHaveLength(1);
    expect(raw!.turns[0]!.content).toContain('这是唯一一条回答');
    expect(raw!.turns[0]!.content).not.toContain('历史会话');
  });
});
