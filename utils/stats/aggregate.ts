/**
 * L2 · 统计口径（ADR-10：所有口径只写在这里，UI 不做二次计算）
 */
import type { Conversation, ConversationSummary, DailyStat, SiteKey } from '@/utils/shared/types';
import { CAPTURE_SITE_META_LIST, isCaptureSite, siteDisplayName } from '@/utils/shared/constants';
import { LIMITS } from '@/utils/shared/constants';
import {
  dateRange,
  daysBetween,
  deltaPct,
  median,
  pct,
  round1,
  sum,
  todayStr,
  tokenEstimate,
  weekRanges,
} from '@/utils/shared/util';
import type {
  ContentStats,
  DeltaMetric,
  OverviewStats,
  TodayStats,
  TrendStats,
  UsageStats,
} from '@/utils/shared/api-types';

export type TrendMetric = 'messages' | 'conversations' | 'chars';

function metricOf(row: DailyStat, metric: TrendMetric): number {
  if (metric === 'messages') return row.msgCount;
  if (metric === 'conversations') return row.convCount;
  return row.charCount;
}

export function delta(value: number, prev: number): DeltaMetric {
  return { value, prev, pct: deltaPct(value, prev) };
}

export function rowsInRange(rows: DailyStat[], from: string, to: string): DailyStat[] {
  return rows.filter((r) => r.date >= from && r.date <= to);
}

export function buildToday(
  rows: DailyStat[],
  pending: { unassigned: number; healthWarnings: number },
  date = todayStr(),
): TodayStats {
  const yesterday = addDaysStrSafe(date, -1);
  const today = rows.filter((r) => r.date === date);
  const prev = rows.filter((r) => r.date === yesterday);

  const conv = delta(sum(today.map((r) => r.convCount)), sum(prev.map((r) => r.convCount)));
  const msg = delta(sum(today.map((r) => r.msgCount)), sum(prev.map((r) => r.msgCount)));
  const chars = delta(sum(today.map((r) => r.charCount)), sum(prev.map((r) => r.charCount)));

  return {
    date,
    conv,
    msg,
    chars,
    tokenEst: tokenEstimate(chars.value),
    pending,
  };
}

function addDaysStrSafe(date: string, deltaDays: number): string {
  const d = new Date(`${date}T00:00:00`);
  d.setDate(d.getDate() + deltaDays);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function buildOverview(
  rows: DailyStat[],
  convs: Pick<Conversation, 'site' | 'messageCount' | 'charCount'>[],
  firstCapturedAt: string | null,
  today = todayStr(),
): OverviewStats {
  const convTotal = convs.length;
  const msgTotal = sum(convs.map((c) => c.messageCount));
  const charTotal = sum(convs.map((c) => c.charCount));
  /**
   * 分母只算「当前支持的可采集站点」。
   *
   * 这里原来写死 15（早期规划的站点数），后来站点表收敛到 11 个，
   * 界面上就永远显示成「11 / 15」，看起来像少覆盖了 4 个站。
   * 分子同样只认站点表里的 key：下架站点的历史会话还在库里，不能算进覆盖；
   * 「本地问答」（插件内提问沉淀的会话）也不是平台，同样不能进分子分母。
   */
  const activeSites = new Set(CAPTURE_SITE_META_LIST.map((m) => m.key));
  const sitesTotal = activeSites.size;
  const sitesCovered = new Set(convs.map((c) => c.site).filter((s) => activeSites.has(s))).size;

  const week = weekRanges(new Date(`${today}T00:00:00`));
  const thisWeek = rowsInRange(rows, week.thisStart, week.thisEnd);
  const prevWeek = rowsInRange(rows, week.prevStart, week.prevEnd);

  const firstDate = firstCapturedAt ? firstCapturedAt.slice(0, 10) : null;
  const keptDays = firstDate ? Math.max(0, daysBetween(firstDate, today) + 1) : 0;

  return {
    convTotal,
    msgTotal,
    charTotal,
    tokenEst: tokenEstimate(charTotal),
    sitesCovered,
    sitesTotal,
    firstCapturedAt,
    keptDays,
    weekConv: delta(
      sum(thisWeek.map((r) => r.convCount)),
      sum(prevWeek.map((r) => r.convCount)),
    ),
    weekChars: delta(
      sum(thisWeek.map((r) => r.charCount)),
      sum(prevWeek.map((r) => r.charCount)),
    ),
  };
}

export function buildUsage(
  all: Pick<Conversation, 'site' | 'messageCount' | 'charCount' | 'capturedAt'>[],
  metric: 'messages' | 'conversations' = 'messages',
): UsageStats {
  // 平台使用情况只算真实平台：本地问答是插件自己产生的，会稀释各平台占比
  const convs = all.filter((c) => isCaptureSite(c.site));
  const bySite = new Map<SiteKey, number>();
  for (const c of convs) bySite.set(c.site, (bySite.get(c.site) ?? 0) + 1);
  const total = convs.length;

  const sorted = [...bySite.entries()].sort((a, b) => b[1] - a[1]);
  const top5 = sorted.slice(0, 5).map(([site, count]) => ({ site, count, pct: pct(count, total) }));
  const restCount = sum(sorted.slice(5).map(([, n]) => n));

  // 热力图：dailyStats 无小时粒度，这里按会话 capturedAt 的本地时刻近似（口径见 ADR-10）
  const matrix: number[][] = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  for (const c of convs) {
    const d = new Date(c.capturedAt);
    if (Number.isNaN(d.getTime())) continue;
    const day = (d.getDay() + 6) % 7; // 0=周一
    const hour = d.getHours();
    const row = matrix[day]!;
    row[hour] = (row[hour] ?? 0) + (metric === 'messages' ? c.messageCount : 1);
  }
  const max = Math.max(0, ...matrix.flat());

  const chars = convs.map((c) => c.charCount);
  const msgTotal = sum(convs.map((c) => c.messageCount));

  return {
    platformShare: top5,
    other: restCount ? { count: restCount, pct: pct(restCount, total) } : null,
    heatmap: { metric, matrix, max },
    avgTurnsPerConv: total ? round1(msgTotal / total / 2) : 0,
    avgCharsPerConv: total ? round1(sum(chars) / total) : 0,
    medianCharsPerConv: round1(median(chars)),
  };
}

export function buildTrend(
  rows: DailyStat[],
  metric: TrendMetric,
  range: 30 | 90 | 365,
  today = todayStr(),
): TrendStats {
  const from = addDaysStrSafe(today, -(range - 1));
  const days = dateRange(from, today);
  const inRange = rowsInRange(rows, from, today).filter((r) => isCaptureSite(r.site));

  const byDate = new Map<string, number>();
  const bySiteDate = new Map<SiteKey, Map<string, number>>();
  for (const r of inRange) {
    byDate.set(r.date, (byDate.get(r.date) ?? 0) + metricOf(r, metric));
    const m = bySiteDate.get(r.site) ?? new Map<string, number>();
    m.set(r.date, (m.get(r.date) ?? 0) + metricOf(r, metric));
    bySiteDate.set(r.site, m);
  }

  const series = days.map((date) => ({ date, value: byDate.get(date) ?? 0 }));

  const siteTotals = [...bySiteDate.entries()]
    .map(([site, m]) => ({ site, total: sum([...m.values()]) }))
    .sort((a, b) => b.total - a.total)
    .slice(0, 5);

  return {
    metric,
    range,
    series,
    bySite: siteTotals.map(({ site }) => {
      const m = bySiteDate.get(site) ?? new Map<string, number>();
      return { site, points: days.map((date) => ({ date, value: m.get(date) ?? 0 })) };
    }),
  };
}

/** 分类分布（overSplit：占比 > 30% 提示拆分） */
export function buildCategoryShare(
  total: number,
  items: { id: string; name: string; color: string; count: number }[],
): ContentStats['categories'] {
  return items
    .map((c) => ({
      ...c,
      pct: pct(c.count, total),
      overSplit: total > 0 && c.count / total > LIMITS.OVER_SPLIT_RATIO,
    }))
    .sort((a, b) => b.count - a.count);
}

export function buildDepthByCategory(
  assignments: { categoryIds: string[] }[],
  convById: Map<string, Pick<ConversationSummary, 'messageCount'>>,
  categories: { id: string; name: string; color: string }[],
  convIdOf: (a: { categoryIds: string[] }, index: number) => string,
): { id: string; name: string; avgTurns: number }[] {
  const buckets = new Map<string, number[]>();
  assignments.forEach((a, i) => {
    const conv = convById.get(convIdOf(a, i));
    if (!conv) return;
    for (const cid of a.categoryIds) {
      const list = buckets.get(cid) ?? [];
      list.push(conv.messageCount / 2);
      buckets.set(cid, list);
    }
  });
  return categories
    .map((c) => {
      const list = buckets.get(c.id) ?? [];
      return { id: c.id, name: c.name, avgTurns: list.length ? round1(sum(list) / list.length) : 0 };
    })
    .sort((a, b) => b.avgTurns - a.avgTurns);
}

/**
 * 各平台答案长度：按会话所属站点（site）聚合，标签用平台名。
 *
 * 旧口径按 `model` 字段聚合，但多数站点并不暴露模型名（只有 DeepSeek 这类
 * 能读到 modelName），结果是「几乎全是未知模型」——图表没有意义。
 * 站点是每份会话都必然有的字段，所以改成平台维度。
 * 已下线站点（数据还在库里，但 SITE_TABLE 里已没有）与本地问答不参与平台维度统计。
 */
export function buildAnswerLenBySite(
  convs: Pick<Conversation, 'site' | 'charCount'>[],
): ContentStats['answerLenBySite'] {
  const buckets = new Map<SiteKey, number[]>();
  for (const c of convs) {
    if (!isCaptureSite(c.site)) continue;
    const list = buckets.get(c.site) ?? [];
    list.push(c.charCount);
    buckets.set(c.site, list);
  }
  return [...buckets.entries()]
    .map(([site, list]) => ({
      site,
      name: siteDisplay(site),
      avgChars: round1(sum(list) / list.length),
      count: list.length,
    }))
    .sort((a, b) => b.avgChars - a.avgChars);
}

export function sitesCoverageText(covered: number): string {
  return `${covered} / ${CAPTURE_SITE_META_LIST.length}`;
}

export function siteDisplay(site: SiteKey): string {
  return siteDisplayName(site);
}
