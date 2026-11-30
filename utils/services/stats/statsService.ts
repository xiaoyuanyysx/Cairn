/**
 * L3 · 统计服务：口径一律调用 utils/stats/aggregate（ADR-10）
 */
import type {
  ContentStats,
  HealthStats,
  OverviewStats,
  TodayStats,
  TrendStats,
  UsageStats,
} from '@/utils/shared/api-types';
import type { Conversation, SiteKey } from '@/utils/shared/types';
import { UNASSIGNED } from '@/utils/shared/types';
import { CAPTURE_SITE_META_LIST, LIMITS } from '@/utils/shared/constants';
import { todayStr, weekRanges } from '@/utils/shared/util';
import { extractKeywords } from '@/utils/stats/keywords';
import {
  buildAnswerLenBySite,
  buildCategoryShare,
  buildOverview,
  buildToday,
  buildTrend,
  buildUsage,
  rowsInRange,
} from '@/utils/stats/aggregate';
import { buildTerms } from '@/utils/stats/search';
import * as dailyStatsRepo from '@/utils/db/repos/dailyStats';
import * as convRepo from '@/utils/db/repos/conversations';
import * as msgRepo from '@/utils/db/repos/messages';
import * as siteRepo from '@/utils/db/repos/sites';
import * as schemeRepo from '@/utils/db/repos/schemes';
import * as catRepo from '@/utils/db/repos/categories';
import * as assignRepo from '@/utils/db/repos/assignments';
import * as cacheRepo from '@/utils/db/repos/derivedCache';
import * as searchRepo from '@/utils/db/repos/searchTerms';

const KEYWORDS_VERSION = 1;

async function allStats() {
  return dailyStatsRepo.listAll();
}

export async function todayStats(): Promise<TodayStats> {
  const [rows, scheme, sites] = await Promise.all([allStats(), schemeRepo.active(), siteRepo.list()]);
  const unassigned = scheme ? await convRepo.countUnassigned(scheme.id) : 0;
  const healthWarnings = sites.filter((s) => s.health === 'warning').length;
  return buildToday(rows, { unassigned, healthWarnings });
}

export async function overviewStats(): Promise<OverviewStats> {
  const [rows, convs, first] = await Promise.all([
    allStats(),
    convRepo.listAll(),
    convRepo.earliestCapturedAt(),
  ]);
  return buildOverview(rows, convs, first);
}

export async function usageStats(metric: 'messages' | 'conversations' = 'messages'): Promise<UsageStats> {
  const convs = await convRepo.listAll();
  return buildUsage(convs, metric);
}

export async function trendsStats(
  metric: 'messages' | 'conversations' | 'chars',
  range: 30 | 90 | 365,
): Promise<TrendStats> {
  const rows = await allStats();
  return buildTrend(rows, metric, range);
}

/* ──────────────────────────── 内容维度 ──────────────────────────── */

async function keywordsFor(schemeId: string, rebuild: boolean): Promise<{ items: ContentStats['keywords']; source: 'cache' | 'rebuilt' }> {
  const key = `keywords:${schemeId}`;
  if (!rebuild) {
    const hit = await cacheRepo.getFresh<ContentStats['keywords']>(key, KEYWORDS_VERSION, LIMITS.KEYWORDS_TTL_MS);
    if (hit) return { items: hit, source: 'cache' };
  }

  const convs = await convRepo.listAll();
  const sample = convs
    .sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt))
    .slice(0, 500);

  const docs = [];
  for (const c of sample) {
    const first = await msgRepo.firstUserMessage(c.id);
    docs.push({ id: c.id, text: `${c.title} ${first?.content?.slice(0, 300) ?? ''}` });
  }
  const items = extractKeywords(docs, LIMITS.KEYWORDS_TOP_N);
  await cacheRepo.put(key, 'keywords', items, KEYWORDS_VERSION);
  return { items, source: 'rebuilt' };
}

export async function contentStats(schemeId: string, rebuildKeywords = false): Promise<ContentStats> {
  const [categories, assigns, convs] = await Promise.all([
    catRepo.listByScheme(schemeId),
    assignRepo.listByScheme(schemeId),
    convRepo.listAll(),
  ]);

  const convById = new Map(convs.map((c) => [c.id, c]));
  const counts = new Map<string, number>();
  let unassignedCount = 0;

  for (const a of assigns) {
    if (!a.categoryIds.length) {
      unassignedCount++;
      continue;
    }
    for (const id of a.categoryIds) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  // 完全没有 assignment 记录的会话也算未分配
  const assignedConvIds = new Set(assigns.filter((a) => a.categoryIds.length).map((a) => a.convId));
  for (const c of convs) if (!assignedConvIds.has(c.id)) unassignedCount++;

  const total = convs.length;
  const items = [
    ...categories.map((c) => ({
      id: c.id,
      name: c.name,
      color: c.color,
      count: counts.get(c.id) ?? 0,
    })),
    {
      id: UNASSIGNED.id,
      name: UNASSIGNED.name,
      color: UNASSIGNED.color,
      count: unassignedCount,
    },
  ].filter((c) => c.id !== UNASSIGNED.id || c.count > 0);

  const categoryStats = buildCategoryShare(total, items);

  // 各分类平均深度
  const depthBuckets = new Map<string, number[]>();
  for (const a of assigns) {
    const conv = convById.get(a.convId);
    if (!conv) continue;
    for (const cid of a.categoryIds) {
      const list = depthBuckets.get(cid) ?? [];
      list.push(conv.messageCount / 2);
      depthBuckets.set(cid, list);
    }
  }
  const depthByCategory = categories
    .map((c) => {
      const list = depthBuckets.get(c.id) ?? [];
      return {
        id: c.id,
        name: c.name,
        avgTurns: list.length ? Math.round((list.reduce((x, y) => x + y, 0) / list.length) * 10) / 10 : 0,
      };
    })
    .sort((a, b) => b.avgTurns - a.avgTurns);

  const kw = await keywordsFor(schemeId, rebuildKeywords);

  return {
    categories: categoryStats,
    keywords: kw.items,
    keywordsSource: kw.source,
    depthByCategory,
    answerLenBySite: buildAnswerLenBySite(convs),
  };
}

/* ──────────────────────────── 健康度 ──────────────────────────── */

export async function healthStats(): Promise<HealthStats> {
  const sites = await siteRepo.list();
  const [msgCount, termCount, cacheBytes, convs] = await Promise.all([
    msgRepo.countAll(),
    searchRepo.countAll(),
    cacheRepo.approxBytes(),
    convRepo.listAll(),
  ]);

  let usageBytes = 0;
  let quotaBytes = 0;
  try {
    const est = await navigator.storage?.estimate?.();
    usageBytes = est?.usage ?? 0;
    quotaBytes = est?.quota ?? 0;
  } catch {
    /* 某些环境不支持 */
  }

  const messagesBytes = convs.reduce((n, c) => n + c.charCount * 2, 0);
  const breakdown = {
    messages: messagesBytes,
    indexes: termCount * 80,
    cache: cacheBytes,
  };
  if (!usageBytes) usageBytes = breakdown.messages + breakdown.indexes + breakdown.cache;

  const alerts = sites
    .filter((s) => s.health === 'warning')
    .map((s) => ({
      site: s.key,
      consecutiveEmpty: s.consecutiveEmpty,
      lastSuccessAt: s.lastCaptureAt,
      adapterVersion: s.adapterVersion,
      hint: `连续 ${s.consecutiveEmpty} 次未解析到消息，站点可能改版。检查项：是否已登录 / 对话页是否正常加载 / 适配器版本 ${s.adapterVersion}`,
    }));

  return {
    sites,
    alerts,
    storage: {
      usageBytes,
      quotaBytes,
      pct: quotaBytes ? Math.round((usageBytes / quotaBytes) * 1000) / 10 : 0,
      breakdown,
    },
  };
}

export async function rebuildStats(scope: 'daily' | 'all' = 'daily'): Promise<{ rebuilt: number; durationMs: number }> {
  const started = Date.now();
  const rebuilt = await dailyStatsRepo.rebuildAll();
  if (scope === 'all') {
    const scheme = await schemeRepo.active();
    if (scheme) await cacheRepo.removeByKind('keywords');
    await searchRepo.clearAll();
    const convs = await convRepo.listAll();
    for (const c of convs.slice(0, 500)) {
      const first = await msgRepo.firstUserMessage(c.id);
      await searchRepo.indexConv(
        c.id,
        buildTerms({ convId: c.id, title: c.title, firstQuery: first?.content }),
      );
    }
  }
  return { rebuilt, durationMs: Date.now() - started };
}

/** 当前周区间（UI 文案用） */
export function currentWeek(): { start: string; end: string } {
  const w = weekRanges(new Date(`${todayStr()}T00:00:00`));
  return { start: w.thisStart, end: w.thisEnd };
}

export function siteCount(): number {
  // 分母只算可采集站点：本地问答（插件内提问）不是平台
  return CAPTURE_SITE_META_LIST.length;
}

/** 供其他服务复用：全部会话（含 site 字段） */
export async function allConversations(): Promise<Conversation[]> {
  return convRepo.listAll();
}

export async function statsInRange(from: string, to: string, sites?: SiteKey[]) {
  const rows = await allStats();
  return rowsInRange(rows, from, to).filter((r) => !sites?.length || sites.includes(r.site));
}
