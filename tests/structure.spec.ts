/**
 * 结构自愈（L1.5）：不依赖任何站点选择器，从页面上「像消息列表的一组同级块」里找对话。
 * 覆盖的是最坏情况 —— 站点改版后配置选择器一个都不命中，甚至连 class 都是哈希。
 */
import { describe, expect, it } from 'vitest';
import { discoverGroups, guessRole, pickBestGroup, structureTurns, textWithoutChrome } from '@/utils/adapters/structure';
import { createHeuristicAdapter, resolveMessageNodes, type HeuristicConfig } from '@/utils/adapters/heuristic';
import { probeSummary } from '@/utils/adapters/diagnostics';
import { buildSnapshotConversation } from '@/utils/adapters/snapshot';
import type { AdapterContext } from '@/utils/adapters/types';

function makeDoc(html: string): Document {
  document.body.innerHTML = html;
  return document;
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

function ctxOf(doc: Document): AdapterContext {
  return {
    doc,
    url: new URL('https://yuanbao.tencent.com/chat/abc123456'),
    signal: new AbortController().signal,
    log: () => undefined,
    sleep: async () => undefined,
    waitFor: async (predicate) => predicate(),
  };
}

/** 元宝式页面：侧边栏是一组链接（aside）+ 主区一组消息（class 全是哈希） */
const PAGE = `
  <aside class="hyc-aside">
    <a href="/chat/1"><span>历史会话一 · 关于导出</span></a>
    <a href="/chat/2"><span>历史会话二 · 关于选题</span></a>
    <a href="/chat/3"><span>历史会话三 · 关于部署</span></a>
  </aside>
  <div class="x7f2">
    <div class="k8a" data-role="user"><p>元宝里的对话怎么导出成 Markdown？</p></div>
    <div class="k8a" data-role="assistant"><p>右上角有导出按钮，也可以装浏览器扩展批量采集。</p></div>
    <div class="k8a" data-role="user"><p>批量采集会不会漏掉长对话的后半段？</p></div>
    <div class="k8a" data-role="assistant"><p>会，所以要先把消息列表往上翻到底再解析，翻不完就标不完整。</p></div>
  </div>`;

describe('结构自愈 · 发现消息组', () => {
  it('没有已知 class 时，也能找到主区那一组消息（排除侧边栏）', () => {
    const doc = makeDoc(PAGE);
    const best = pickBestGroup(doc);
    expect(best).not.toBeNull();
    expect(best!.nodes).toHaveLength(4);
    expect(best!.nodes[0]!.textContent).toContain('怎么导出成 Markdown');
    // 侧边栏绝不能被当成消息
    expect(best!.nodes.some((n) => (n.textContent ?? '').includes('历史会话一'))).toBe(false);
  });

  it('一个选择器都不命中时，解析层自动用结构自愈（而不是 0 轮）', () => {
    const doc = makeDoc(PAGE);
    const cfg = cfgOf({ messageSelectors: ['.never-existed'] });
    const nodes = resolveMessageNodes(doc, cfg);
    expect(nodes).toHaveLength(4);
    expect(nodes[0]!.textContent).toContain('怎么导出成 Markdown');
  });

  it('连角色语义都没有时，按「与上一条相反」兜底，顺序不乱', () => {
    const doc = makeDoc(`
      <div class="a1">
        <div class="b1"><p>第一句话是用户的提问，长度也够一格。</p></div>
        <div class="b1"><p>第二句话是助手的回答，长度也够一格。</p></div>
        <div class="b1"><p>第三句话又是用户的追问，长度也够一格。</p></div>
        <div class="b1"><p>第四句话又是助手的回答，长度也够一格。</p></div>
      </div>`);
    const turns = structureTurns(pickBestGroup(doc)!.nodes);
    expect(turns.map((t) => t.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(turns[0]!.content).toContain('第一句话是用户的提问');
  });

  it('只有侧边栏链接列表时返回 null，不硬猜', () => {
    const doc = makeDoc(`
      <aside class="hyc-aside">
        <a href="/chat/1">历史会话一</a><a href="/chat/2">历史会话二</a><a href="/chat/3">历史会话三</a>
      </aside>`);
    expect(pickBestGroup(doc)).toBeNull();
  });

  it('推荐问题那种短按钮组不算消息', () => {
    const doc = makeDoc(`
      <main>
        <div class="tips">
          <button>帮我写周报</button><button>翻译一段话</button><button>总结文章</button><button>做个表格</button>
        </div>
        <p>页面其余部分是空的。</p>
      </main>`);
    expect(pickBestGroup(doc)).toBeNull();
  });

  it('长回答内部的段落组不算消息列表（否则一段回答会被拆成五条）', () => {
    const doc = makeDoc(`
      <div class="msg">
        <p>第一段，很长的一段解释文字，说明这个方案为什么可行。</p>
        <p>第二段，继续解释实现的细节和边界情况，避免踩坑。</p>
        <p>第三段，总结一下前两段的结论以及后续要做的计划。</p>
        <p>第四段，补充一些注意事项和常见误解的澄清说明。</p>
      </div>`);
    expect(pickBestGroup(doc)).toBeNull();
  });

  it('思考块走文案锚点分离，正文不带思考过程', () => {
    const doc = makeDoc(`
      <div class="a1">
        <div class="b1"><p>帮我把这段代码改成 TypeScript，顺便解释一下类型。</p></div>
        <div class="b1">
          <div class="k9"><button>已深度思考</button><p>先看看原代码里的隐式 any 在哪些地方。</p></div>
          <p>改好了，主要加了三个接口定义。</p>
        </div>
      </div>`);
    const turns = structureTurns(pickBestGroup(doc)!.nodes);
    expect(turns).toHaveLength(2);
    expect(turns[1]!.thinking).toContain('隐式 any');
    expect(turns[1]!.content).toContain('主要加了三个接口定义');
    expect(turns[1]!.content).not.toContain('先看看原代码');
  });

  it('guessRole 认属性语义，认不出就返回 null', () => {
    const doc = makeDoc(`
      <div id="a" data-role="user"><p>x</p></div>
      <div id="b" class="answer-block"><p>y</p></div>
      <div id="c"><p>z</p></div>`);
    expect(guessRole(doc.querySelector('#a')!)).toBe('user');
    expect(guessRole(doc.querySelector('#b')!)).toBe('assistant');
    // 没有任何证据：宁可 null，交给交替兜底，也不假装认出来了
    expect(guessRole(doc.querySelector('#c')!)).toBeNull();
  });

  it('discoverGroups 按分数排序，主消息组排第一', () => {
    const doc = makeDoc(PAGE);
    const groups = discoverGroups(doc);
    expect(groups.length).toBeGreaterThan(0);
    expect(groups[0]!.score).toBeGreaterThanOrEqual(groups[groups.length - 1]!.score);
  });
});

describe('快照兜底 · 分块优先，整页文本垫底', () => {
  it('能分块时产出多轮「降级解析」，而不是一锅文本', async () => {
    const doc = makeDoc(PAGE);
    const snap = await buildSnapshotConversation({
      doc,
      url: new URL('https://yuanbao.tencent.com/chat/abc123456'),
    });
    expect(snap?.mode).toBe('structure');
    expect(snap?.conv.recovered).toBe(true);
    expect(snap?.conv.snapshot).toBeUndefined();
    expect(snap?.conv.turns).toHaveLength(4);
    expect(snap?.conv.turns[0]!.content).toContain('怎么导出成 Markdown');
    // 侧边栏文字不该进正文
    const joined = snap!.conv.turns.map((t) => t.content).join('\n');
    expect(joined).not.toContain('历史会话一');
    // 降级结果一定是 partial，不能当完整会话覆盖旧记录
    expect(snap?.conv.partial).toBe(true);
  });

  it('分不出块时退整页文本，但先剔掉侧边栏/导航', async () => {
    const long = '这是一段足够长的对话正文，用来模拟页面上的实际内容。'.repeat(6);
    const doc = makeDoc(`
      <nav><a href="/a">导航一</a><a href="/b">导航二</a></nav>
      <aside class="hyc-aside"><a href="/chat/1">历史会话一</a></aside>
      <main><p>${long}</p></main>`);
    const snap = await buildSnapshotConversation({
      doc,
      url: new URL('https://yuanbao.tencent.com/chat/abc123456'),
    });
    expect(snap?.mode).toBe('text');
    expect(snap?.conv.snapshot).toBe(true);
    const text = snap!.conv.turns[0]!.content;
    expect(text).toContain('这是一段足够长的对话正文');
    expect(text).not.toContain('导航一');
    expect(text).not.toContain('历史会话一');
  });

  it('textWithoutChrome 剔目录型链接容器与语义骨架，但保留正文里的链接', () => {
    const doc = makeDoc(`
      <div id="page">
        <ul class="nav-list">
          <li><a href="/1">目录一</a></li><li><a href="/2">目录二</a></li><li><a href="/3">目录三</a></li>
        </ul>
        <div class="body">
          <p>正文第一段，足够长的一段话。</p>
          <p>参考 <a href="https://example.com/doc">这份文档</a> 里的第二段说明。</p>
        </div>
      </div>`);
    const text = textWithoutChrome(doc.querySelector('#page')!);
    expect(text).not.toContain('目录一');
    expect(text).toContain('正文第一段');
    expect(text).toContain('这份文档');
  });
});

describe('结构自愈 · 与适配器/readiness 的配合', () => {
  it('适配器在改版页面（选择器全废）上仍能产出多轮', async () => {
    const doc = makeDoc(PAGE);
    const adapter = createHeuristicAdapter(
      cfgOf({
        messageSelectors: ['.never-existed'],
        roleAttrs: ['data-role'],
        contentSelectors: ['p'],
      }),
    );
    const raw = await adapter.parseConversation(ctxOf(doc));
    expect(raw?.turns.length).toBe(4);
    expect(raw?.turns[0]!.role).toBe('user');
    expect(raw?.turns[1]!.content).toContain('右上角有导出按钮');
  });

  it('诊断快照里能看出「节点是选择器给的还是自愈给的」', async () => {
    // 选择器全废 → 自愈接管
    const auto = createHeuristicAdapter(
      cfgOf({ messageSelectors: ['.never-existed'], roleAttrs: ['data-role'], contentSelectors: ['p'] }),
    );
    const p1 = await auto.probe!(ctxOf(makeDoc(PAGE)));
    expect(p1.insight?.resolvedBy).toBe('auto');
    expect(p1.insight!.autoScore!).toBeGreaterThan(45);
    expect(probeSummary(p1)).toContain('结构自愈');

    // 选择器命中且可信 → 还是走配置
    const bySelector = createHeuristicAdapter(
      cfgOf({ messageSelectors: ['.k8a'], roleAttrs: ['data-role'], contentSelectors: ['p'] }),
    );
    const p2 = await bySelector.probe!(ctxOf(makeDoc(PAGE)));
    expect(p2.insight?.resolvedBy).toBe('selector');
    expect(p2.insight!.selectorScore).toBeGreaterThanOrEqual(58);
  });

  it('诊断快照里能看到文案锚点定位到的思考块', async () => {
    const doc = makeDoc(`
      <div class="a1">
        <div class="b1"><p>帮我把这段代码改成 TypeScript。</p></div>
        <div class="b1">
          <div class="k9"><button>已深度思考</button><p>先看看隐式 any 在哪些地方。</p></div>
          <p>改好了。</p>
        </div>
      </div>`);
    const adapter = createHeuristicAdapter(
      cfgOf({ messageSelectors: ['.b1'], contentSelectors: ['p'], thinkingSelectors: [] }),
    );
    const probe = await adapter.probe!(ctxOf(doc));
    expect(probe.insight?.thinkingAnchors).toBe(1);
    expect(probe.insight?.thinkingLabels[0]).toContain('已深度思考');
  });
});
