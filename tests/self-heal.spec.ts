/**
 * 抗改版三件套：
 *  1. 消息节点「打分自愈」——第一组选择器抓歪了，自动换更像消息的那组；
 *  2. 思考块「文案锚点」——class 变了也能靠「已深度思考」这类文案定位；
 *  3. 解析失败「页面文本快照」——结构化失败也不至于空白。
 */
import { describe, expect, it } from 'vitest';
import { findThinkingAnchors } from '@/utils/adapters/anchors';
import {
  createHeuristicAdapter,
  resolveMessageNodes,
  type HeuristicConfig,
} from '@/utils/adapters/heuristic';
import { buildSnapshotConversation } from '@/utils/adapters/snapshot';
import { domToTextExcluding } from '@/utils/adapters/dom';
import type { AdapterContext } from '@/utils/adapters/types';

function makeDoc(html: string): Document {
  document.body.innerHTML = html;
  return document;
}

function makeCtx(doc: Document, href = 'https://yuanbao.tencent.com/chat/abc123456'): AdapterContext {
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
    id: 'yuanbao',
    version: 1,
    displayName: '元宝',
    hosts: ['yuanbao.tencent.com'],
    messageSelectors: [],
    ...over,
  };
}

describe('打分自愈 · 消息节点选择', () => {
  // 整页外壳：改版后老选择器命中的是它，正文很长（真实页面里它就是一整页）
  const SHELL = '这是一整段被误当成消息的页面容器文本，里面还有别的东西。'.repeat(60);
  const PAGE = `
    <div class="page-shell">
      <p>${SHELL}</p>
      <p>第二段。</p>
    </div>
    <div class="list">
      <div class="row" data-side="user"><p>元宝怎么导出对话？</p></div>
      <div class="row" data-side="assistant"><p>右上角有个导出按钮。</p></div>
      <div class="row" data-side="user"><p>找不到。</p></div>
      <div class="row" data-side="assistant"><p>那就在侧边栏采集。</p></div>
    </div>`;

  it('第一组选择器只命中一个「整页容器」时，改用更像消息的那组', () => {
    const doc = makeDoc(PAGE);
    const nodes = resolveMessageNodes(
      doc,
      cfgOf({
        // 模拟改版：老选择器还能命中，但命中的是整页外壳
        messageSelectors: ['.page-shell', '.row'],
        roleAttrs: ['data-side'],
      }),
    );
    expect(nodes).toHaveLength(4);
    expect(nodes[0]!.getAttribute('data-side')).toBe('user');
  });

  it('第一组本身就是对的（有角色证据）时，仍然优先用它', () => {
    const doc = makeDoc(PAGE);
    const nodes = resolveMessageNodes(
      doc,
      cfgOf({ messageSelectors: ['.row', '.page-shell'], roleAttrs: ['data-side'] }),
    );
    expect(nodes).toHaveLength(4);
  });

  it('一组都没命中时不报错，返回空', () => {
    const doc = makeDoc('<div>nothing here</div>');
    expect(resolveMessageNodes(doc, cfgOf({ messageSelectors: ['.nope'] }))).toHaveLength(0);
  });
});

describe('文案锚点 · 思考块定位', () => {
  const TURN = `
    <div class="turn" data-r="assistant">
      <div class="body">
        <div class="fold-block">
          <button type="button"><span>已深度思考</span></button>
          <div class="think-text"><p>我需要先确认用户上传的文件类型。</p></div>
        </div>
        <p>真正给用户的回答在这里。</p>
      </div>
    </div>`;

  it('class 全变了也能按「已深度思考」找到折叠块', () => {
    const doc = makeDoc(TURN);
    const turn = doc.querySelector('.turn')!;
    const anchors = findThinkingAnchors(turn);
    expect(anchors).toHaveLength(1);
    expect(anchors[0]!.className).toContain('fold-block');
  });

  it('正文里只是「提到」思考过程时不会被整段切掉', () => {
    const doc = makeDoc(`
      <div class="turn">
        <div class="body"><p>元宝的思考过程默认是折叠的，点一下就能展开。</p></div>
      </div>`);
    const turn = doc.querySelector('.turn')!;
    expect(findThinkingAnchors(turn)).toHaveLength(0);
    expect(domToTextExcluding(turn.querySelector('.body'), [], [])).toContain('默认是折叠的');
  });

  it('端到端：thinking 归到思考、正文只剩回答', async () => {
    const adapter = createHeuristicAdapter(
      cfgOf({
        messageSelectors: ['.turn'],
        roleAttrs: ['data-r'],
        contentSelectors: ['.body'],
        // 关键：不给 class 选择器，模拟「改版后 thinkingSelectors 全废」
        thinkingSelectors: [],
      }),
    );
    const doc = makeDoc(TURN);
    const raw = await adapter.parseConversation(makeCtx(doc));
    const turn = raw?.turns[0];
    expect(turn?.thinking).toContain('我需要先确认用户上传的文件类型');
    expect(turn?.content).toContain('真正给用户的回答在这里');
    expect(turn?.content).not.toContain('已深度思考');
    expect(turn?.content).not.toContain('我需要先确认');
  });
});

describe('快照兜底 · 解析失败也不空白', () => {
  const LONG = '这是一段足够长的对话正文，用来模拟页面上的实际内容。'.repeat(6);

  it('结构化解析不出消息时，退回整页文本快照', async () => {
    const doc = makeDoc(`
      <aside><a href="/chat/1">历史会话一</a><a href="/chat/2">历史会话二</a></aside>
      <main><p>${LONG}</p></main>`);
    const snap = await buildSnapshotConversation({
      doc,
      url: new URL('https://yuanbao.tencent.com/chat/abc123456'),
    });
    expect(snap?.mode).toBe('text');
    expect(snap?.conv.snapshot).toBe(true);
    expect(snap?.conv.partial).toBe(true);
    expect(snap?.conv.turns).toHaveLength(1);
    expect(snap?.conv.turns[0]!.content).toContain('这是一段足够长的对话正文');
    // 页面框架（侧边栏）不该混进正文
    expect(snap?.conv.turns[0]!.content).not.toContain('历史会话一');
  });

  it('页面几乎是空的（登录墙/风控）时不生成快照', async () => {
    const doc = makeDoc('<main><p>请先登录</p></main>');
    const snap = await buildSnapshotConversation({
      doc,
      url: new URL('https://yuanbao.tencent.com/chat/abc123456'),
    });
    expect(snap).toBeNull();
  });

  it('复用适配器算出的标题与 remoteId', async () => {
    const doc = makeDoc(`<main><p>${LONG}</p></main>`);
    const snap = await buildSnapshotConversation({
      doc,
      url: new URL('https://yuanbao.tencent.com/chat/abc123456'),
      base: {
        remoteId: 'abc123456',
        remoteIdSource: 'url',
        title: '元宝导出测试',
        url: 'https://yuanbao.tencent.com/chat/abc123456',
        turns: [],
      },
    });
    expect(snap?.conv.remoteId).toBe('abc123456');
    expect(snap?.conv.title).toBe('元宝导出测试');
  });
});
