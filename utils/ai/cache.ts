/**
 * L1 · AI 结果缓存（INTERFACES §7.6）
 * key = sha256({ v: promptVersion, type, model, inputHash })，命中条件 7 天内。
 */
import { sha256Hex } from '@/utils/shared/util';
import { get as cacheGet, put as cachePut, removeByKind } from '@/utils/db/repos/derivedCache';

export const AI_CACHE_TTL_MS = 7 * 24 * 3_600_000;

export async function inputHashOf(parts: (string | number | undefined)[]): Promise<string> {
  return (await sha256Hex(parts.map((p) => String(p ?? '')).join('\u0001'))).slice(0, 32);
}

export async function makeCacheKey(input: {
  version: number;
  type: string;
  model: string;
  inputHash: string;
}): Promise<string> {
  return sha256Hex(JSON.stringify({ v: input.version, type: input.type, model: input.model, inputHash: input.inputHash }));
}

export async function readAiCache<T>(key: string, version: number): Promise<T | null> {
  const hit = await cacheGet<T>(key);
  if (!hit) return null;
  if (hit.version !== version) return null;
  if (Date.now() - new Date(hit.builtAt).getTime() > AI_CACHE_TTL_MS) return null;
  return hit.value;
}

export async function writeAiCache<T>(key: string, type: string, value: T, version: number): Promise<void> {
  await cachePut(key, `ai:${type}`, value, version);
}

export async function clearAiCache(): Promise<number> {
  const kinds = ['ai:classify', 'ai:summary', 'ai:actionItems', 'ai:ask', 'ai:suggest'];
  let n = 0;
  for (const k of kinds) n += await removeByKind(k);
  return n;
}
