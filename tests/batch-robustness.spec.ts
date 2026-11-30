/**
 * 批量导出的健壮性回归（2026-11）
 *
 * 三条都来自真实反馈「只有批量导出变差、还容易断开/卡住、导出内容也不对」：
 *  1. 侧边栏历史列表也用了 `data-virtual-list-item-key`，于是消息选择器一次命中
 *     「消息 + 会话标题」两组 —— 导出的 md 里夹着一堆会话标题（内容不对）；
 *  2. 切会话时 SPA 的地址先变、消息区后变，必须靠「消息区指纹变了没有」确认，
 *     只看 URL 会把上一条的内容存成这一条（内容不对）；
 *  3. 断点续跑要从 convIndex 接着走，否则「继续」等于把整个站点重采一遍（卡住）。
 */
import { describe, expect, it } from 'vitest';
import { ADAPTERS } from '@/utils/adapters/registry';
import type { AdapterContext } from '@/utils/adapters/types';
import {
  contiguousPrefix,
  convSwitchVerdict,
  dateFixesFromList,
  dateFixesFromSessions,
  mergeDateFixes,
  isLiveJobStatus,
  makeQueue,
  planSiteWork,
  planSlots,
} from '@/utils/services/capture/jobRunner';
import { DEFAULT_SETTINGS } from '@/utils/settings/defaults';
import { migrateSettings } from '@/utils/settings/store';

const deepseek = ADAPTERS.deepseek;

function makeCtx(doc: Document, href = 'https://chat.deepseek.com/a/chat/s/69aec8f1-df89-4527-83f7-343e0cd09b2f'): AdapterContext {
  return {
    doc,
    url: new URL(href),
    signal: new AbortController().signal,
    log: () => undefined,
    sleep: async () => undefined,
    waitFor: async (predicate) => predicate(),
  };
}

const Q = (n: number) =>
  `<div data-virtual-list-item-key="m${n}">
     <div class="ds-message">
       <div class="ds-collapsible-text"><div><span>第 ${n} 个问题：这件事应该从哪里开始做，需要准备哪些材料？</span></div></div>
     </div>
   </div>`;

const A = (n: number) =>
  `<div data-virtual-list-item-key="m${n}">
     <div class="ds-message">
       <div class="ds-markdown ds-assistant-message-main-content">
         <p>第 ${n} 个回答：先列一份清单，把材料按顺序摆好，然后一步一步处理，最后整体检查一遍。</p>
       </div>
     </div>
   </div>`;

const SIDEBAR = `
  <div class="sidebar" data-testid="sidebar">
    <div data-virtual-list-item-key="s1">
      <a href="/a/chat/s/aaaaaaaa-1111-2222-3333-444444444444"><div>Grok 使用指南</div></a>
    </div>
    <div data-virtual-list-item-key="s2">
      <a href="/a/chat/s/bbbbbbbb-1111-2222-3333-444444444444"><div>千问使用指南</div></a>
    </div>
    <div data-virtual-list-item-key="s3">
      <a href="/a/chat/s/cccccccc-1111-2222-3333-444444444444"><div>豆包使用指南</div></a>
    </div>
  </div>`;

describe('DeepSeek · 侧边栏虚拟列表混进消息组', () => {
  it('同一属性同时命中消息与历史会话行时，只取消息', async () => {
    document.body.innerHTML = `<div class="app">${SIDEBAR}
      <div class="chat-body"><div class="ds-virtual-list-visible-items">
        ${Q(1)}${A(1)}${Q(2)}${A(2)}
      </div></div>
    </div>`;

    const raw = (await deepseek.parseConversation(makeCtx(document)))!;
    const texts = raw.turns.map((t) => t.content).join('\n');
    expect(raw.turns).toHaveLength(4);
    expect(texts).toContain('第 1 个问题');
    expect(texts).toContain('第 2 个回答');
    // 侧边栏标题一条都不能混进来
    expect(texts).not.toContain('Grok 使用指南');
    expect(texts).not.toContain('千问使用指南');
  });

  it('整组都是链接（纯文本会话列表）时不清空，交给上层判定', async () => {
    document.body.innerHTML = `<div class="app">${SIDEBAR}<div class="chat-body"></div></div>`;
    const raw = (await deepseek.parseConversation(makeCtx(document)))!;
    // 会话页没有消息就往回退（这里只要不抛错、不把侧边栏当成 4 条对话即可）
    expect(raw.turns.length).toBeLessThanOrEqual(3);
  });
});

describe('批量切会话 · 内容是否真的换过来了', () => {
  const want = 'aaaaaaaa-1111-2222-3333-444444444444';

  it('地址对了、内容还是上一条 → stale（不能拿去采集）', () => {
    expect(convSwitchVerdict(want, { convId: want, sig: '4#第1问#第2答', count: 4 }, '4#第1问#第2答')).toBe(
      'stale',
    );
  });

  it('地址对了、内容是新的 → ok', () => {
    expect(convSwitchVerdict(want, { convId: want, sig: '6#另一问#另一答', count: 6 }, '4#第1问#第2答')).toBe(
      'ok',
    );
  });

  it('还在渲染（0 条消息）→ stale，继续等而不是采空', () => {
    expect(convSwitchVerdict(want, { convId: want, sig: '0##', count: 0 }, '')).toBe('stale');
  });

  it('压根没切过去 → wrong', () => {
    expect(convSwitchVerdict(want, { convId: 'bbbb', sig: '2#甲#乙', count: 2 }, '4#第1问#第2答')).toBe(
      'wrong',
    );
    expect(convSwitchVerdict(want, null, '')).toBe('wrong');
  });

  it('本来就停在这条会话上（没有切换前指纹）→ 只要有消息就算 ok', () => {
    expect(convSwitchVerdict(want, { convId: want, sig: '4#第1问#第2答', count: 4 }, '')).toBe('ok');
  });
});

describe('并发采集 · 任务领取', () => {
  const stubs = [
    { remoteId: 'aaaaaaaa-1111', title: 'A', url: 'https://x/a' },
    { remoteId: 'sid:b', title: 'B' }, // 侧边栏 div + onClick：没有直达链接
    { remoteId: 'cccccccc-3333', title: 'C', url: 'https://x/c' },
  ];

  it('后台标签页只领「有直达链接」的会话，没有链接的留给主标签页', () => {
    const q = makeQueue([0, 1, 2]);
    expect(q.claim(true, stubs)).toBe(0);
    // 第 1 条没有 url：后台标签页跳过它，直接领第 2 条
    expect(q.claim(true, stubs)).toBe(2);
    expect(q.claim(true, stubs)).toBe(null);
    // 主标签页把剩下的（没有链接的那条）领走
    expect(q.claim(false, stubs)).toBe(1);
    expect(q.claim(false, stubs)).toBe(null);
  });

  it('每条只被领一次（并发下不能重复采同一条）', () => {
    const q = makeQueue([0, 1, 2]);
    const got = [q.claim(false, stubs), q.claim(true, stubs), q.claim(false, stubs), q.claim(true, stubs)];
    expect(new Set(got.filter((x) => x !== null)).size).toBe(got.filter((x) => x !== null).length);
    expect(q.remaining()).toEqual([]);
  });
});

describe('并发采集 · 续跑位置', () => {
  it('乱序完成时取「最小的未完成」：中间的洞不能让续跑跳过去', () => {
    expect(contiguousPrefix(0, new Set([0, 1, 3, 4]))).toBe(2);
  });

  it('全完成 → 等于末尾；一条没完成 → 停在起点', () => {
    expect(contiguousPrefix(0, new Set([0, 1, 2]))).toBe(3);
    expect(contiguousPrefix(5, new Set([6, 7]))).toBe(5);
  });
});

/**
 * 「多线程不能同时运行」的根因：同窗口后台标签页是隐藏的，虚拟列表不渲染、
 * 计时器被节流，两条采不全就回退串行。所以并发槽位必须各开一个窗口 ——
 * 这段锁住「开几个、开什么」的判定。
 */
describe('并发采集 · 并行槽位规划', () => {
  it('默认 4 路 + 独立窗口 → 开 3 个可见 worker', () => {
    expect(planSlots({ concurrency: 4, total: 100, urlCount: 0, parallelWindows: true })).toEqual({
      extras: 3,
      isolate: true,
    });
  });

  it('关掉独立窗口时只能用「有直达链接」的条目算并发度', () => {
    // 没有链接 → 后台标签页点不动侧边栏，一个都不开（否则就是白开+回退）
    expect(planSlots({ concurrency: 4, total: 100, urlCount: 0, parallelWindows: false })).toEqual({
      extras: 0,
      isolate: false,
    });
    expect(planSlots({ concurrency: 4, total: 100, urlCount: 10, parallelWindows: false })).toEqual({
      extras: 3,
      isolate: false,
    });
  });

  it('会话太少时不值得开窗口：每条 worker 至少 2 条', () => {
    expect(planSlots({ concurrency: 4, total: 3, urlCount: 3, parallelWindows: true }).extras).toBe(1);
    expect(planSlots({ concurrency: 4, total: 1, urlCount: 1, parallelWindows: true }).extras).toBe(0);
  });

  it('串行（1）不开 worker；超界的并发数按 8 夹住', () => {
    expect(planSlots({ concurrency: 1, total: 500, urlCount: 500, parallelWindows: true })).toEqual({
      extras: 0,
      isolate: false,
    });
    expect(planSlots({ concurrency: 99, total: 500, urlCount: 500, parallelWindows: true }).extras).toBe(7);
  });
});

/**
 * 「全部抓完了却一直显示抓取中」的根因：任务收尾是「写终态 → 落盘索引/关窗口
 * （大库要几秒）→ 摘运行表」。中间这段时间 `capture.job.active` 会把一个
 * status=completed 的任务返回给界面，界面照它渲染就是一条永不消失的
 * 「批量抓取中 100%」；而且界面一看到终态就停轮询，这条行再也刷不掉。
 * 所以「还在跑」必须只认 running/queued。
 */
describe('任务收尾 · 只在跑的任务算运行中', () => {
  it('running / queued 才算运行中', () => {
    expect(isLiveJobStatus('running')).toBe(true);
    expect(isLiveJobStatus('queued')).toBe(true);
  });

  it('completed / paused / cancelled / failed 一律不算', () => {
    for (const s of ['completed', 'paused', 'cancelled', 'failed']) {
      expect(isLiveJobStatus(s)).toBe(false);
    }
  });
});

/**
 * 「继续/同步」不该重抓已经抓过的会话。
 *
 * 老做法只记一个 convIndex 数字：清单顺序一变、或中途有两条没采到，这个数字
 * 就和「实际抓到哪」对不上 —— 点「继续」会把几百条已抓过的重跑一遍。
 * 现在按 remoteId 对照库里有没有。
 */
describe('同步抓取 · 跳过已抓过的会话', () => {
  const stubs = [
    { remoteId: 'a', title: 'A' },
    { remoteId: 'b', title: 'B' },
    { remoteId: 'c', title: 'C' },
  ];

  it('重新抓取（没有已抓索引）→ 全部都要抓', () => {
    expect(planSiteWork(stubs, null)).toEqual([0, 1, 2]);
  });

  it('同步抓取 → 跳过抓全的，保留没抓过的和只抓了半截的', () => {
    const known = new Map([
      ['a', { messageCount: 12, partial: false }],
      ['b', { messageCount: 3, partial: true }],
    ]);
    expect(planSiteWork(stubs, known)).toEqual([1, 2]);
  });

  it('库里记录是 0 条消息（上次没采到内容）→ 也要重抓', () => {
    const known = new Map([['a', { messageCount: 0, partial: false }]]);
    expect(planSiteWork(stubs, known)).toEqual([0, 1, 2]);
  });
});

/**
 * 侧边栏清单里带着每条对话的「最后对话时间」。同步抓取时顺手把库里那批
 * 「当时只能写成采集那天」的记录改过来 —— 否则本地文档按消息时间排序全挤在
 * 抓取日、导出的文件名也全是那天，而重新抓取上千条要跑很久。
 */
describe('同步抓取 · 顺手修正已抓对话的日期', () => {
  const entry = (patch: Partial<{ id: string; lastMessageAt: string; capturedAt: string }> = {}) => ({
    id: 'c1',
    lastMessageAt: '2026-11-28T10:00:00+08:00',
    capturedAt: '2026-11-28T10:00:00+08:00',
    ...patch,
  });

  it('原来的值是采集时间 → 用清单里的日期改正', () => {
    const known = new Map([['a', entry()]]);
    expect(dateFixesFromList(known, [{ remoteId: 'a', title: 'A', lastMessageAt: '2026-11-20' }])).toEqual([
      { id: 'c1', lastMessageAt: '2026-11-20' },
    ]);
  });

  it('清单里的日期更新（后来又聊过）→ 也跟着改', () => {
    const known = new Map([['a', entry({ lastMessageAt: '2026-11-01', capturedAt: '2026-10-01' })]]);
    expect(dateFixesFromList(known, [{ remoteId: 'a', title: 'A', lastMessageAt: '2026-11-20' }])).toHaveLength(1);
  });

  it('清单里的日期反而更旧、且库里不是采集时间 → 不动（可能解析错了）', () => {
    const known = new Map([['a', entry({ lastMessageAt: '2026-11-20T09:00:00+08:00', capturedAt: '2026-11-25' })]]);
    expect(dateFixesFromList(known, [{ remoteId: 'a', title: 'A', lastMessageAt: '2026-11-10' }])).toEqual([]);
  });

  it('同一天只升级精度（日期 → 日期+时分），其它一律不动', () => {
    const known = new Map([
      ['a', entry({ lastMessageAt: '2026-11-20' })],
      ['b', entry({ lastMessageAt: '2026-11-20T09:00:00+08:00' })],
    ]);
    const fixes = dateFixesFromList(known, [
      { remoteId: 'a', title: 'A', lastMessageAt: '2026-11-20T18:30:00+08:00' },
      { remoteId: 'b', title: 'B', lastMessageAt: '2026-11-20' },
    ]);
    expect(fixes).toEqual([{ id: 'c1', lastMessageAt: '2026-11-20T18:30:00+08:00' }]);
  });

  it('清单没给时间 / 库里没有这条 → 跳过', () => {
    const known = new Map([['a', entry()]]);
    expect(dateFixesFromList(known, [{ remoteId: 'a', title: 'A' }])).toEqual([]);
    expect(dateFixesFromList(known, [{ remoteId: 'zzz', title: 'Z', lastMessageAt: '2026-11-20' }])).toEqual([]);
  });
});

/**
 * 侧边栏没有日期、消息区也没有时间戳时（DeepSeek），页面自己请求的会话列表
 * 里带着每条会话的 updated_at —— 用它修正老记录。
 */
describe('同步抓取 · 用页面接口里的会话时间修正日期', () => {
  const row = (patch: Partial<{ id: string; title: string; lastMessageAt: string; capturedAt: string }>) => ({
    id: patch.id ?? 'c1',
    title: patch.title ?? '周报整理',
    lastMessageAt: patch.lastMessageAt ?? '2026-11-28T10:00:00+08:00',
    capturedAt: patch.capturedAt ?? '2026-11-28T10:00:00+08:00',
  });

  it('按 remoteId 精确匹配，采集日改成真实结束日', () => {
    const known = new Map([['sess-1', row({})]]);
    expect(dateFixesFromSessions(known, [{ id: 'sess-1', at: '2026-11-20T18:30:00+08:00' }])).toEqual([
      { id: 'c1', lastMessageAt: '2026-11-20T18:30:00+08:00' },
    ]);
  });

  it('remoteId 对不上时按标题回退；同名多条不猜', () => {
    const known = new Map([
      ['hash-a', row({ id: 'c1', title: 'React 学习' })],
      ['hash-b', row({ id: 'c2', title: '周报整理' })],
      ['hash-c', row({ id: 'c3', title: '周报整理' })],
    ]);
    expect(dateFixesFromSessions(known, [{ title: 'React学习', at: '2026-11-19T09:00:00+08:00' }])).toEqual([
      { id: 'c1', lastMessageAt: '2026-11-19T09:00:00+08:00' },
    ]);
    expect(dateFixesFromSessions(known, [{ title: '周报整理', at: '2026-11-19T09:00:00+08:00' }])).toEqual([]);
  });

  it('接口时间比库里旧、且库里不是采集时间 → 不动', () => {
    const known = new Map([['sess-1', row({ lastMessageAt: '2026-11-20T09:00:00+08:00', capturedAt: '2026-11-25' })]]);
    expect(dateFixesFromSessions(known, [{ id: 'sess-1', at: '2026-11-10T09:00:00+08:00' }])).toEqual([]);
  });

  it('同一 id 的两份修正合并时保留精度更高的一条', () => {
    expect(
      mergeDateFixes(
        [{ id: 'c1', lastMessageAt: '2026-11-20' }],
        [{ id: 'c1', lastMessageAt: '2026-11-20T18:30:00+08:00' }],
      ),
    ).toEqual([{ id: 'c1', lastMessageAt: '2026-11-20T18:30:00+08:00' }]);
  });
});

describe('并发采集 · worker 领取顺序', () => {  const stubs = [
    { remoteId: 'sid:a', title: 'A' },
    { remoteId: 'bbbbbbbb-2222', title: 'B', url: 'https://x/b' },
    { remoteId: 'sid:c', title: 'C' },
    { remoteId: 'dddddddd-3333', title: 'D', url: 'https://x/d' },
  ];

  it('独立窗口先挑有直达链接的（省一次点击），没有才退回点侧边栏', () => {
    const q = makeQueue([0, 1, 2, 3]);
    expect(q.claimPreferUrl(stubs)).toBe(1);
    expect(q.claimPreferUrl(stubs)).toBe(3);
    // 剩下都只有 div + onClick：可见窗口里照样点得动
    expect(q.claimPreferUrl(stubs)).toBe(0);
    expect(q.claimPreferUrl(stubs)).toBe(2);
    expect(q.claimPreferUrl(stubs)).toBe(null);
  });
});

describe('设置 · 每日上限已取消', () => {
  it('默认配置里没有每日上限，并发默认 4、并行窗口默认开', () => {
    expect('dailyLimitPerSite' in DEFAULT_SETTINGS.capture).toBe(false);
    expect(DEFAULT_SETTINGS.capture.concurrency).toBe(4);
    expect(DEFAULT_SETTINGS.capture.parallelWindows).toBe(true);
  });

  it('老配置（v2 + 每日上限 500）迁移后丢掉上限，并发提到 4', () => {
    const old = {
      schemaVersion: 2,
      capture: { autoSync: false, intervalMs: 300, retry: 1, failThreshold: 3, dailyLimitPerSite: 500 },
    };
    const next = migrateSettings(old);
    expect('dailyLimitPerSite' in next.capture).toBe(false);
    expect(next.capture.concurrency).toBe(4);
    expect(next.schemaVersion).toBe(4);
  });

  it('并发数越界会被夹到 1–8', () => {
    expect(migrateSettings({ capture: { concurrency: 99 } }).capture.concurrency).toBe(8);
    // 0/负数等于「没配」：迁移按老默认处理，抬到 4
    expect(migrateSettings({ capture: { concurrency: 0 } }).capture.concurrency).toBe(4);
    // 用户手动调过的值不覆盖（只有还停在老默认 2 的才被提到 4）
    expect(migrateSettings({ capture: { concurrency: 3 } }).capture.concurrency).toBe(3);
  });
});
