/**
 * L3 · AI 能力：摘要 / 待办 / RAG 问答
 */
import { KeeperError, toApiError } from '@/utils/shared/errors';
import type { ActionItem, AiJob, Conversation } from '@/utils/shared/types';
import type { AskResult, IntentResult } from '@/utils/shared/api-types';
import { isoNow, uuid } from '@/utils/shared/util';
import { getSettings } from '@/utils/settings/store';
import { broadcast, publish } from '@/utils/messaging/ports';
import { costOf } from '@/utils/ai/pricing';
import { inputHashOf } from '@/utils/ai/cache';
import {
  buildActionItemsPrompt,
  buildAskPrompt,
  buildSuggestPrompt,
  buildSummaryMapPrompt,
  buildSummaryReducePrompt,
  parseActionItems,
  parseSuggestCategories,
  parseSummary,
} from '@/utils/ai/prompts';
import { judgeIntent } from '@/utils/intent/judge';
import { makeLevel1Classifier } from '@/utils/ai/router';
import { queryTerms, snippetOf } from '@/utils/stats/search';
import * as convRepo from '@/utils/db/repos/conversations';
import * as msgRepo from '@/utils/db/repos/messages';
import * as aiJobRepo from '@/utils/db/repos/aiJobs';
import * as actionRepo from '@/utils/db/repos/actionItems';
import * as cacheRepo from '@/utils/db/repos/derivedCache';
import * as logRepo from '@/utils/db/repos/logs';
import * as searchRepo from '@/utils/db/repos/searchTerms';
import * as askLogRepo from '@/utils/db/repos/askLog';
import { archiveAsk, type ArchiveAskInput } from './askArchive';
import { aiRouter } from './client';

function modelOf(ref: string): string {
  return ref.split('/').slice(1).join('/') || ref;
}

async function newJob(type: AiJob['type'], total: number): Promise<AiJob> {
  const settings = await getSettings();
  const ref = settings.ai.cheapModelId || settings.ai.defaultModelId;
  const job: AiJob = {
    id: uuid(),
    type,
    status: 'running',
    provider: ref.split('/')[0] ?? 'unknown',
    model: modelOf(ref),
    batchSize: settings.classify.batchSize,
    total,
    done: 0,
    tokensIn: 0,
    tokensOut: 0,
    costEst: 0,
    startedAt: isoNow(),
  };
  await aiJobRepo.put(job);
  return job;
}

async function transcriptOf(convId: string): Promise<string> {
  const messages = await msgRepo.listByConv(convId);
  return messages
    .map((m) => `${m.role === 'user' ? '用户' : '助手'}：${m.content}`)
    .join('\n\n');
}

/* ──────────────────────────── 摘要 ──────────────────────────── */

export async function startSummaryJob(convIds: string[]): Promise<{ jobId: string }> {
  const job = await newJob('summary', convIds.length);
  void runSummary(job, convIds);
  return { jobId: job.id };
}

async function runSummary(job: AiJob, convIds: string[]): Promise<void> {
  const settings = await getSettings();
  let done = 0;
  let tokensIn = 0;
  let tokensOut = 0;
  let costEst = 0;

  for (const convId of convIds) {
    const conv = await convRepo.get(convId);
    if (!conv) continue;
    const transcript = await transcriptOf(convId);

    try {
      const cached = await cacheRepo.getFresh<{ summary: string; keywords: string[] }>(
        `summary:${convId}`,
        1,
        7 * 24 * 3_600_000,
      );
      let result = cached;

      if (!result) {
        // map：单段 ≤ 6000 字符，最多 8 段（超出等距采样）
        const chunks = splitChunks(transcript, 6000, 8);
        const parts = [];
        for (const chunk of chunks) {
          const p = buildSummaryMapPrompt(chunk, conv.title);
          const res = await aiRouter.chat(
            {
              model: job.model,
              messages: [
                { role: 'system', content: p.system },
                { role: 'user', content: p.user },
              ],
              temperature: 0.2,
              maxTokens: 500,
              json: true,
            },
            { tier: 'cheap' },
          );
          tokensIn += res.usage.in;
          tokensOut += res.usage.out;
          const parsed = parseSummary(res.text);
          if (parsed) parts.push(parsed);
        }
        if (!parts.length) throw new KeeperError('E_AI_BAD_JSON', '摘要生成失败');

        const reduce = buildSummaryReducePrompt(parts, conv.title);
        const res = await aiRouter.chat(
          {
            model: job.model,
            messages: [
              { role: 'system', content: reduce.system },
              { role: 'user', content: reduce.user },
            ],
            temperature: 0.2,
            maxTokens: 500,
            json: true,
          },
          { tier: 'cheap' },
        );
        tokensIn += res.usage.in;
        tokensOut += res.usage.out;
        result = parseSummary(res.text) ?? { summary: parts.map((p) => p.summary).join(' '), keywords: [] };

        await cacheRepo.put(`summary:${convId}`, 'summary', result, 1);
      }

      done++;
      await aiJobRepo.patch(job.id, { done, tokensIn, tokensOut, costEst });
      publish('ai', 'evt.ai.progress', { jobId: job.id, type: 'summary', done, total: convIds.length, tokensIn, tokensOut, costEst });
    } catch (e) {
      const err = toApiError(e);
      await aiJobRepo.patch(job.id, { status: 'paused', error: err });
      publish('ai', 'evt.ai.error', { jobId: job.id, error: err });
      return;
    }
  }

  costEst = costOf(job.model, { in: tokensIn, out: tokensOut });
  await aiJobRepo.patch(job.id, { status: 'completed', done, tokensIn, tokensOut, costEst, finishedAt: isoNow() });
  publish('ai', 'evt.ai.done', { jobId: job.id, status: 'completed', done, costEst, failedBatches: [] });
}

function splitChunks(text: string, size: number, max: number): string[] {
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size));
  if (chunks.length <= max) return chunks;
  // 等距采样
  const step = chunks.length / max;
  return Array.from({ length: max }, (_, i) => chunks[Math.floor(i * step)] ?? '');
}

export async function getSummary(convId: string): Promise<{ summary: string; keywords: string[] } | null> {
  const hit = await cacheRepo.get<{ summary: string; keywords: string[] }>(`summary:${convId}`);
  return hit?.value ?? null;
}

/* ──────────────────────────── 待办 ──────────────────────────── */

export async function startActionItemsJob(convIds: string[]): Promise<{ jobId: string }> {
  const job = await newJob('actionItems', convIds.length);
  void runActionItems(job, convIds);
  return { jobId: job.id };
}

async function runActionItems(job: AiJob, convIds: string[]): Promise<void> {
  let done = 0;
  let tokensIn = 0;
  let tokensOut = 0;

  for (const convId of convIds) {
    const conv = await convRepo.get(convId);
    if (!conv) continue;
    try {
      const transcript = await transcriptOf(convId);
      const p = buildActionItemsPrompt(conv, transcript);
      const res = await aiRouter.chat(
        {
          model: job.model,
          messages: [
            { role: 'system', content: p.system },
            { role: 'user', content: p.user },
          ],
          temperature: 0.2,
          maxTokens: 800,
          json: true,
        },
        { tier: 'cheap' },
      );
      tokensIn += res.usage.in;
      tokensOut += res.usage.out;

      const items: ActionItem[] = parseActionItems(res.text).map((it) => ({
        id: uuid(),
        convId,
        text: it.text,
        ...(it.dueHint ? { dueHint: it.dueHint } : {}),
        status: 'open',
        extractedAt: isoNow(),
      }));
      await actionRepo.putMany(items);
      done++;
      await aiJobRepo.patch(job.id, { done, tokensIn, tokensOut });
      publish('ai', 'evt.ai.progress', { jobId: job.id, type: 'actionItems', done, total: convIds.length, tokensIn, tokensOut, costEst: 0 });
    } catch (e) {
      const err = toApiError(e);
      await aiJobRepo.patch(job.id, { status: 'paused', error: err });
      publish('ai', 'evt.ai.error', { jobId: job.id, error: err });
      return;
    }
  }

  const costEst = costOf(job.model, { in: tokensIn, out: tokensOut });
  await aiJobRepo.patch(job.id, { status: 'completed', done, tokensIn, tokensOut, costEst, finishedAt: isoNow() });
  await broadcast('evt.db.changed', { stores: ['actionItems'] });
  publish('ai', 'evt.ai.done', { jobId: job.id, status: 'completed', done, costEst, failedBatches: [] });
}

/* ──────────────────────────── 建议词表 ──────────────────────────── */

export async function startSuggestCategoriesJob(
  schemeId: string,
  sampleSize = 60,
): Promise<{ jobId: string }> {
  const job = await newJob('suggestCategories', 1);
  void (async () => {
    try {
      const convs = await convRepo.listAll();
      const samples = convs.slice(0, sampleSize).map((c) => ({ title: c.title }));
      const p = buildSuggestPrompt(samples);
      const res = await aiRouter.chat(
        {
          model: job.model,
          messages: [
            { role: 'system', content: p.system },
            { role: 'user', content: p.user },
          ],
          temperature: 0.4,
          maxTokens: 600,
          json: true,
        },
        { tier: 'cheap' },
      );
      const items = parseSuggestCategories(res.text);
      await cacheRepo.put(`suggest:${schemeId}`, 'suggest', items, 1);
      const costEst = costOf(job.model, res.usage);
      await aiJobRepo.patch(job.id, {
        status: 'completed',
        done: 1,
        tokensIn: res.usage.in,
        tokensOut: res.usage.out,
        costEst,
        finishedAt: isoNow(),
      });
      publish('ai', 'evt.ai.done', { jobId: job.id, status: 'completed', done: 1, costEst, failedBatches: [] });
    } catch (e) {
      const err = toApiError(e);
      await aiJobRepo.patch(job.id, { status: 'failed', error: err, finishedAt: isoNow() });
      publish('ai', 'evt.ai.error', { jobId: job.id, error: err });
    }
  })();
  return { jobId: job.id };
}

export async function getSuggestedCategories(schemeId: string): Promise<{ name: string; note?: string }[] | null> {
  const hit = await cacheRepo.get<{ name: string; note?: string }[]>(`suggest:${schemeId}`);
  return hit?.value ?? null;
}

/* ──────────────────────────── RAG 问答 ──────────────────────────── */

/**
 * 归档问答，失败只记日志。
 *
 * 归档涉及 6 张表的事务，任何一步炸掉（例如升级中被旧标签页锁库）都不该
 * 让用户拿不到答案 —— 这条路径是「锦上添花」，不是回答的前置条件。
 */
async function archiveQuietly(input: ArchiveAskInput): Promise<void> {
  try {
    await archiveAsk(input);
    void askLogRepo.prune();
  } catch (e) {
    console.warn('[aick] 问答归档失败（本次回答仍正常返回）', e);
  }
}

export async function judge(query: string): Promise<IntentResult> {
  const settings = await getSettings();
  const classifier = makeLevel1Classifier(settings, aiRouter);
  const result = await judgeIntent(query, {
    enabled: settings.intent.enabled,
    level1: settings.intent.level1,
    allowList: settings.intent.allowList,
    classify: classifier,
  });

  await logRepo.addIntentLog({
    id: uuid(),
    queryHash: (await inputHashOf([query])).slice(0, 16),
    ...(settings.privacy.keepIntentQuery ? { query } : {}),
    verdict: result.verdict,
    allowed: !result.blocked,
    createdAt: isoNow(),
  });

  return result;
}

export async function askWithRag(
  query: string,
  opts: { allowOverride?: boolean } = {},
): Promise<AskResult> {
  const intent = await judge(query);
  if (intent.blocked && !opts.allowOverride) {
    throw new KeeperError('E_INTENT_BLOCKED', '这句话更像通用提问', { intent });
  }

  const job = await newJob('ask', 1);

  // 分词必须和建索引时用同一套（Intl.Segmenter）：索引里存的是「部署」「方案」，
  // 之前按空格切分中文整句 → 精确匹配一个长串 → 永远 0 命中 → 模型只能答「暂无资料」。
  const terms = queryTerms(query);
  const searchTerms = terms.length ? terms : query.split(/\s+/).filter(Boolean).slice(0, 6);

  // 召回：倒排索引 → 会话。同一会话命中越多词分越高。
  const score = new Map<string, number>();
  for (const t of searchTerms) {
    const ids = await searchRepo.query(t, 40);
    ids.forEach((id, i) => {
      score.set(id, (score.get(id) ?? 0) + 1 + Math.max(0, 0.3 - i * 0.01));
    });
  }
  let candidates = [...score.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([id]) => id);
  let source: 'index' | 'title' | 'none' = candidates.length ? 'index' : 'none';

  // 索引没命中时退一步：标题子串匹配。索引只建了标题 + 首问 + 前 6 条消息的前 200 字，
  // 大量会话本来就不在倒排里，只靠索引会「看着有数据却问不出来」。
  if (!candidates.length) {
    const all = await convRepo.listAll();
    const needles = [query.trim().toLowerCase(), ...searchTerms].filter((s) => s.length >= 2);
    const hits = all.filter((c) => {
      const title = c.title.toLowerCase();
      return needles.some((n) => title.includes(n));
    });
    if (hits.length) {
      candidates = hits.slice(0, 6).map((c) => c.id);
      source = 'title';
    }
  }

  const contexts: { title: string; text: string; convId: string; site: Conversation['site'] }[] = [];

  for (const id of candidates) {
    const conv = await convRepo.get(id);
    if (!conv) continue;
    const messages = await msgRepo.listByConv(id);
    const text = messages.map((m) => m.content).join('\n');
    contexts.push({ title: conv.title, text, convId: id, site: conv.site });
  }

  // 一条资料都没召回：调模型只会换来一句「资料中没有相关内容」，白花钱。
  // 直接给出可执行的下一步，用户才知道该去重建索引还是先抓数据。
  if (!contexts.length) {
    const totalConversations = await convRepo.countAll();
    await aiJobRepo.patch(job.id, {
      status: 'completed',
      done: 1,
      tokensIn: 0,
      tokensOut: 0,
      costEst: 0,
      finishedAt: isoNow(),
    });
    const answer =
      totalConversations === 0
        ? '本地还没有采集到会话。先打开目标站点点「抓取」（或「批量全部抓取」），入库后再问。'
        : '没有检索到相关的本地会话。可以试试：①「设置 → 存储 → 重建检索索引」；②换个更具体的说法（带上项目名、框架名、报错关键词）；③确认要问的内容确实已经抓取入库。';
    // 没检索到也要留痕：用户回头能看见「我确实问过这条」，不至于重复问
    await archiveQuietly({
      jobId: job.id,
      query,
      answer,
      citations: [],
      intentVerdict: intent.verdict,
      model: job.model,
      tokensIn: 0,
      tokensOut: 0,
      costEst: 0,
      retrieved: 0,
      retrieveSource: 'none',
    });
    return {
      answer,
      citations: [],
      intent,
      tokensIn: 0,
      tokensOut: 0,
      costEst: 0,
      jobId: job.id,
      retrieved: 0,
      retrieveSource: 'none',
      totalConversations,
    };
  }

  const prompt = buildAskPrompt(query, contexts);
  const res = await aiRouter.chat(
    {
      model: job.model,
      messages: [
        { role: 'system', content: prompt.system },
        { role: 'user', content: prompt.user },
      ],
      temperature: 0.2,
      maxTokens: 1200,
    },
    { tier: 'default' },
  );

  const costEst = costOf(job.model, res.usage);
  await aiJobRepo.patch(job.id, {
    status: 'completed',
    done: 1,
    tokensIn: res.usage.in,
    tokensOut: res.usage.out,
    costEst,
    finishedAt: isoNow(),
  });

  const citations = contexts.slice(0, 4).map((c) => ({
    convId: c.convId,
    title: c.title,
    site: c.site,
    snippet: snippetOf(c.text, searchTerms),
  }));

  const totalConversations = await convRepo.countAll();

  // 问答也沉淀：askLog 供「提问记录」回看，同时进对话库（site=local）可分类/导出/检索。
  // 归档失败不能影响这次回答 —— 用户问到了才最重要，落库可以下次重试。
  await archiveQuietly({
    jobId: job.id,
    query,
    answer: res.text,
    citations,
    intentVerdict: intent.verdict,
    model: job.model,
    tokensIn: res.usage.in,
    tokensOut: res.usage.out,
    costEst,
    retrieved: contexts.length,
    retrieveSource: source,
  });

  return {
    answer: res.text,
    citations,
    intent,
    tokensIn: res.usage.in,
    tokensOut: res.usage.out,
    costEst,
    jobId: job.id,
    retrieved: contexts.length,
    retrieveSource: source,
    totalConversations,
  };
}
