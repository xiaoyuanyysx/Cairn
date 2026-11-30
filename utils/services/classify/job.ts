/**
 * L3 · AI 分类任务（ARCHITECTURE §4.4）
 *
 * - 候选：排除 locked（I2），scope=unassigned 只取未分配
 * - 每批边界检查预算与暂停；超预算 → paused（保留已完成部分）
 * - 结果必须过词表白名单（I10）
 */
import { KeeperError, toApiError } from '@/utils/shared/errors';
import type { AiJob, Assignment, Category, Conversation } from '@/utils/shared/types';
import { isoNow, sleep, uuid } from '@/utils/shared/util';
import type { AiJobStartParams } from '@/utils/shared/api-types';
import { getSettings } from '@/utils/settings/store';
import { broadcast, publish } from '@/utils/messaging/ports';
import {
  PROMPT_VERSION,
  buildClassifyPrompt,
  parseClassifyResult,
} from '@/utils/ai/prompts';
import { makeCacheKey, inputHashOf, readAiCache, writeAiCache } from '@/utils/ai/cache';
import * as aiJobRepo from '@/utils/db/repos/aiJobs';
import * as convRepo from '@/utils/db/repos/conversations';
import * as msgRepo from '@/utils/db/repos/messages';
import * as catRepo from '@/utils/db/repos/categories';
import * as assignRepo from '@/utils/db/repos/assignments';
import * as schemeRepo from '@/utils/db/repos/schemes';
import { aiRouter } from '../ai/client';

interface Control {
  paused: boolean;
  cancelled: boolean;
  batches: string[][];
  failedBatches: number[];
  params: Extract<AiJobStartParams, { type: 'classify' }>;
}

const controls = new Map<string, Control>();

export function isClassifyRunning(): string | null {
  for (const [id, c] of controls) if (!c.paused && !c.cancelled) return id;
  return null;
}

function refParts(ref: string): { provider: string; model: string } {
  const [provider, ...rest] = ref.split('/');
  return { provider: provider || 'unknown', model: rest.join('/') || ref };
}

async function candidates(params: Extract<AiJobStartParams, { type: 'classify' }>): Promise<Conversation[]> {
  const settings = await getSettings();
  const scheme = await schemeRepo.get(params.schemeId);
  if (!scheme) throw new KeeperError('E_NOT_FOUND', '方案不存在');

  const [convs, assigns] = await Promise.all([
    convRepo.listAll(),
    assignRepo.listByScheme(params.schemeId),
  ]);
  const byConv = new Map(assigns.map((a) => [a.convId, a]));

  return convs.filter((c) => {
    const a = byConv.get(c.id);
    if (a?.locked && !settings.classify.allowAiOverwriteManual) return false;
    if (a?.source === 'manual' && !settings.classify.allowAiOverwriteManual) return false;
    if (params.scope === 'unassigned') return !a || a.categoryIds.length === 0;
    return true;
  });
}

async function applyResults(
  schemeId: string,
  results: { convId: string; categoryNames: string[]; confidence: number }[],
  categories: Category[],
): Promise<number> {
  const nameToId = new Map(categories.map((c) => [c.name, c.id]));
  const now = isoNow();
  const items: Assignment[] = [];

  for (const r of results) {
    const prev = await assignRepo.get(schemeId, r.convId);
    if (prev?.locked) continue; // I2：手动锁定永不被 AI 覆盖
    const ids = r.categoryNames.map((n) => nameToId.get(n)).filter((x): x is string => Boolean(x));
    // 置信度过低且结果为空 → 跳过，保持一致
    if (!ids.length && r.confidence < 0.3) continue;
    items.push({
      id: `${schemeId}:${r.convId}`,
      schemeId,
      convId: r.convId,
      categoryIds: [...new Set(ids)],
      source: 'ai',
      locked: false,
      confidence: r.confidence,
      assignedAt: now,
    });
  }

  await assignRepo.putMany(items);
  await broadcast('evt.db.changed', { stores: ['assignments'] });
  return items.length;
}

async function patchJob(jobId: string, delta: Partial<AiJob>): Promise<AiJob | null> {
  try {
    return await aiJobRepo.patch(jobId, delta);
  } catch {
    return null;
  }
}

async function runJob(jobId: string, params: Extract<AiJobStartParams, { type: 'classify' }>): Promise<void> {
  const control = controls.get(jobId);
  if (!control) return;

  const settings = await getSettings();
  const categories = await catRepo.listByScheme(params.schemeId);
  if (!categories.length) {
    await patchJob(jobId, {
      status: 'failed',
      error: toApiError(new KeeperError('E_INVALID_ARG', '该方案还没有词条')),
      finishedAt: isoNow(),
    });
    controls.delete(jobId);
    return;
  }

  const batchSize = Math.min(12, Math.max(2, params.batchSize ?? settings.classify.batchSize));
  const convs = await candidates(params);
  const batches: string[][] = [];
  for (let i = 0; i < convs.length; i += batchSize) {
    batches.push(convs.slice(i, i + batchSize).map((c) => c.id));
  }
  control.batches = batches;

  await patchJob(jobId, { status: 'running', total: convs.length, batchSize });
  const modelRef = settings.ai.cheapModelId || settings.ai.defaultModelId;
  const { provider, model } = refParts(modelRef);

  let done = 0;
  let tokensIn = 0;
  let tokensOut = 0;
  let costEst = 0;
  let allFailed = batches.length > 0;

  for (let bi = 0; bi < batches.length; bi++) {
    // 暂停 / 取消：批次边界检查
    while (control.paused && !control.cancelled) await sleep(400);
    if (control.cancelled) {
      await patchJob(jobId, { status: 'cancelled', finishedAt: isoNow(), done, tokensIn, tokensOut, costEst });
      publish('ai', 'evt.ai.done', { jobId, status: 'cancelled', done, costEst, failedBatches: control.failedBatches });
      controls.delete(jobId);
      return;
    }

    const ids = batches[bi] ?? [];
    const items = [];
    for (const id of ids) {
      const conv = convs.find((c) => c.id === id);
      if (!conv) continue;
      const first = await msgRepo.firstUserMessage(id);
      items.push({ convId: id, title: conv.title, query: first?.content });
    }

    const { system, user, maxTokens } = buildClassifyPrompt(categories, items);
    const vocabKey = categories.map((c) => `${c.name}:${c.note ?? ''}`).join('|');
    const inputHash = await inputHashOf([vocabKey, PROMPT_VERSION.CLASSIFY, ...items.map((i) => `${i.convId}|${i.title}|${i.query ?? ''}`)]);
    const cacheKey = await makeCacheKey({ version: PROMPT_VERSION.CLASSIFY, type: 'classify', model, inputHash });

    try {
      const cached = await readAiCache<{ convId: string; categoryNames: string[]; confidence: number }[]>(
        cacheKey,
        PROMPT_VERSION.CLASSIFY,
      );

      let parsed = cached;
      if (!parsed) {
        const res = await aiRouter.chat(
          {
            model,
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: user },
            ],
            temperature: 0,
            maxTokens,
            json: true,
          },
          { tier: 'cheap' },
        );

        tokensIn += res.usage.in;
        tokensOut += res.usage.out;
        parsed = parseClassifyResult(res.text, categories.map((c) => c.name));

        if (!parsed.length) {
          // 解析失败：追加约束重试一次（§7.4.1）
          const retry = await aiRouter.chat(
            {
              model,
              messages: [
                { role: 'system', content: system },
                { role: 'user', content: user },
                { role: 'user', content: '上次输出无法解析，请只输出 JSON。' },
              ],
              temperature: 0,
              maxTokens,
              json: true,
            },
            { tier: 'cheap' },
          );
          tokensIn += retry.usage.in;
          tokensOut += retry.usage.out;
          parsed = parseClassifyResult(retry.text, categories.map((c) => c.name));
          if (!parsed.length) throw new KeeperError('E_AI_BAD_JSON', '该批结果无法解析');
        }

        await writeAiCache(cacheKey, 'classify', parsed, PROMPT_VERSION.CLASSIFY);
      }

      await applyResults(params.schemeId, parsed, categories);
      allFailed = false;
      done += items.length;
    } catch (e) {
      const err = toApiError(e);
      control.failedBatches.push(bi);
      if (err.code === 'E_AI_BUDGET_EXCEEDED') {
        await patchJob(jobId, {
          status: 'paused',
          error: err,
          done,
          tokensIn,
          tokensOut,
          costEst,
        });
        publish('ai', 'evt.ai.error', { jobId, error: err });
        controls.delete(jobId);
        return;
      }
      if (err.code === 'E_AI_AUTH' || err.code === 'E_AI_NOT_CONFIGURED') {
        await patchJob(jobId, { status: 'failed', error: err, done, tokensIn, tokensOut, costEst, finishedAt: isoNow() });
        publish('ai', 'evt.ai.error', { jobId, error: err });
        controls.delete(jobId);
        return;
      }
    }

    const job = await patchJob(jobId, { done, tokensIn, tokensOut, costEst });
    publish('ai', 'evt.ai.progress', {
      jobId,
      type: 'classify',
      done,
      total: convs.length,
      tokensIn,
      tokensOut,
      costEst,
    });
    void job;
  }
  const status: AiJob['status'] = allFailed && batches.length ? 'failed' : 'completed';
  await patchJob(jobId, { status, done, tokensIn, tokensOut, costEst, finishedAt: isoNow() });
  publish('ai', 'evt.ai.done', { jobId, status, done, costEst, failedBatches: control.failedBatches });
  controls.delete(jobId);
}

/* ──────────────────────────── 对外 API ──────────────────────────── */

export async function startClassifyJob(
  params: Extract<AiJobStartParams, { type: 'classify' }>,
): Promise<{ jobId: string }> {
  if (isClassifyRunning()) throw new KeeperError('E_BUSY', '已有 AI 任务在运行');
  const settings = await getSettings();
  const modelRef = settings.ai.cheapModelId || settings.ai.defaultModelId;
  const { provider, model } = refParts(modelRef);
  const jobId = uuid();

  const job: AiJob = {
    id: jobId,
    type: 'classify',
    status: 'queued',
    provider,
    model,
    batchSize: params.batchSize ?? settings.classify.batchSize,
    total: 0,
    done: 0,
    tokensIn: 0,
    tokensOut: 0,
    costEst: 0,
    startedAt: isoNow(),
  };
  await aiJobRepo.put(job);

  controls.set(jobId, {
    paused: false,
    cancelled: false,
    batches: [],
    failedBatches: [],
    params,
  });
  void runJob(jobId, params).catch(async (e) => {
    await patchJob(jobId, { status: 'failed', error: toApiError(e), finishedAt: isoNow() });
    controls.delete(jobId);
  });

  return { jobId };
}

export async function pauseAiJob(jobId: string): Promise<AiJob> {
  const c = controls.get(jobId);
  if (c) c.paused = true;
  const job = await patchJob(jobId, { status: 'paused' });
  if (!job) throw new KeeperError('E_NOT_FOUND', '任务不存在');
  return job;
}

export async function resumeAiJob(jobId: string): Promise<AiJob> {
  const c = controls.get(jobId);
  if (c) {
    c.paused = false;
    const job = await patchJob(jobId, { status: 'running' });
    if (!job) throw new KeeperError('E_NOT_FOUND', '任务不存在');
    return job;
  }
  throw new KeeperError('E_NOT_FOUND', '任务已结束，无法继续。请重新发起分类');
}

export async function cancelAiJob(jobId: string): Promise<AiJob> {
  const c = controls.get(jobId);
  if (c) c.cancelled = true;
  const job = await patchJob(jobId, { status: 'cancelled', finishedAt: isoNow() });
  if (!job) throw new KeeperError('E_NOT_FOUND', '任务不存在');
  return job;
}

export async function aiJobStatus(jobId?: string): Promise<AiJob | null> {
  if (jobId) return aiJobRepo.get(jobId);
  const running = isClassifyRunning();
  if (running) return aiJobRepo.get(running);
  return (await aiJobRepo.latestByStatus('running')) ?? (await aiJobRepo.recent(1))[0] ?? null;
}

export async function retryBatch(jobId: string, batchIndex: number): Promise<{ jobId: string }> {
  const control = controls.get(jobId);
  if (!control) {
    throw new KeeperError('E_NOT_FOUND', '任务已结束，请重新发起分类');
  }
  if (!control.batches[batchIndex]?.length) {
    throw new KeeperError('E_INVALID_ARG', '该批次不存在');
  }
  // 以同一方案重跑（已完成的会话会被缓存命中，实际只消耗失败批次的 token）
  return startClassifyJob(control.params);
}
