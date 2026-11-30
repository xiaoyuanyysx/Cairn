/**
 * L1 · Settings 读写（chrome.storage.local）
 *
 * - defaults 完整兜底，patch 白名单 + 深合并 + 数值 clamp
 * - Key 与 Settings 分仓存储：任何 get 只返回掩码（ADR-08）
 */
import { browser } from 'wxt/browser';
import { KeeperError } from '@/utils/shared/errors';
import type { DeepPartial, ProviderConfig, Settings } from '@/utils/shared/types';
import { clamp } from '@/utils/shared/util';
import { DEFAULT_SETTINGS, SETTINGS_RANGES } from './defaults';

const SETTINGS_KEY = 'aick:settings';
const KEYS_KEY = 'aick:apiKeys';

type ApiKeyMap = Record<string, string>;

let cache: Settings | null = null;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 只保留 defaults 里存在的键；数组整体替换 */
function mergeKnown<T>(defaults: T, patch: unknown): T {
  if (!isPlainObject(defaults) || !isPlainObject(patch)) {
    return (patch === undefined ? defaults : patch) as T;
  }
  const out: Record<string, unknown> = { ...(defaults as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in (defaults as Record<string, unknown>))) continue; // 拒绝未知键
    const dv = (defaults as Record<string, unknown>)[k];
    out[k] = isPlainObject(dv) && isPlainObject(v) ? mergeKnown(dv, v) : v;
  }
  return out as T;
}

function getPath(obj: Record<string, unknown>, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, k) => (isPlainObject(acc) ? acc[k] : undefined), obj);
}

function setPath(obj: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i]!;
    const next = cur[key];
    if (!isPlainObject(next)) return;
    cur = next;
  }
  cur[parts[parts.length - 1]!] = value;
}

function clampRanges(s: Settings): Settings {
  const raw = s as unknown as Record<string, unknown>;
  for (const [path, [min, max]] of Object.entries(SETTINGS_RANGES)) {
    const v = getPath(raw, path);
    if (typeof v === 'number') setPath(raw, path, clamp(Math.round(v), min, max));
  }
  return s;
}

/** 旧版本设置补齐默认值 + 丢弃未知键（INTERFACES §10 兜底） */
export function migrateSettings(raw: unknown): Settings {
  const merged = mergeKnown(DEFAULT_SETTINGS, raw ?? {});
  const prevVersion =
    typeof (raw as { schemaVersion?: unknown } | null)?.schemaVersion === 'number'
      ? ((raw as { schemaVersion: number }).schemaVersion)
      : 1;
  /**
   * v1 → v2：会话间隔的老默认值是 800ms，几百条批量采集光等待就十几分钟。
   * 只改「还停在老默认值」的配置（用户手动调过就尊重原值）。
   */
  if (prevVersion < 2 && merged.capture.intervalMs === 800) merged.capture.intervalMs = 300;
  /**
   * v2 → v3：取消「单站每日上限」。
   *
   * 老配置里存着 `dailyLimitPerSite`，默认 500 —— 全量采集跑到一半就停在
   * 「已达今日上限」，第二天才能接着来。新默认值里已经没有这个键，
   * `mergeKnown` 会直接丢弃它（白名单机制），这里只需要把版本号抬上去。
   */
  /**
   * v3 → v4：并发默认值 2 → 4。
   *
   * 2 路并行时单条会话 1.5~3 秒，全量上千条要跑一个多小时。只改「还停在老默认
   * 值」的配置；用户手动调过（1、3、5…）就原样保留。
   */
  if (prevVersion < 4 && merged.capture.concurrency <= 2) merged.capture.concurrency = 4;
  merged.schemaVersion = 4;
  return clampRanges(merged);
}

export async function getSettings(): Promise<Settings> {
  if (cache) return cache;
  const stored = await browser.storage.local.get(SETTINGS_KEY);
  cache = migrateSettings(stored?.[SETTINGS_KEY]);
  return cache;
}

export async function patchSettings(
  patch: DeepPartial<Settings>,
): Promise<{ settings: Settings; changedKeys: (keyof Settings)[] }> {
  const prev = await getSettings();
  const merged = clampRanges(mergeKnown(prev, patch));
  const changedKeys = (Object.keys(patch) as (keyof Settings)[]).filter(
    (k) => JSON.stringify(prev[k]) !== JSON.stringify(merged[k]),
  );
  await browser.storage.local.set({ [SETTINGS_KEY]: merged });
  cache = merged;
  return { settings: merged, changedKeys };
}

export async function resetSettings(
  scope: 'all' | 'capture' | 'classify' | 'ai' | 'intent' | 'ui',
): Promise<Settings> {
  const prev = await getSettings();
  if (scope === 'all') {
    const next: Settings = {
      ...DEFAULT_SETTINGS,
      // 目录与当前方案属于用户既有绑定，重置不清空
      directory: prev.directory,
      classify: { ...DEFAULT_SETTINGS.classify, activeSchemeId: prev.classify.activeSchemeId },
      ai: { ...DEFAULT_SETTINGS.ai, providers: prev.ai.providers },
    };
    await browser.storage.local.set({ [SETTINGS_KEY]: next });
    cache = next;
    return next;
  }
  const next = { ...prev, [scope]: { ...DEFAULT_SETTINGS[scope] } } as Settings;
  await browser.storage.local.set({ [SETTINGS_KEY]: next });
  cache = next;
  return next;
}

/** 仅 Background 调用 */
export async function replaceSettings(next: Settings): Promise<Settings> {
  const merged = clampRanges(migrateSettings(next));
  await browser.storage.local.set({ [SETTINGS_KEY]: merged });
  cache = merged;
  return merged;
}

export function invalidateSettingsCache(): void {
  cache = null;
}

/* ──────────────────────────── API Key（单向，ADR-08） ──────────────────────────── */

export async function getApiKey(providerId: string): Promise<string | null> {
  const stored = await browser.storage.local.get(KEYS_KEY);
  const map = (stored?.[KEYS_KEY] ?? {}) as ApiKeyMap;
  return map[providerId] ?? null;
}

export async function setApiKey(providerId: string, apiKey: string): Promise<void> {
  const stored = await browser.storage.local.get(KEYS_KEY);
  const map = (stored?.[KEYS_KEY] ?? {}) as ApiKeyMap;
  map[providerId] = apiKey;
  await browser.storage.local.set({ [KEYS_KEY]: map });
}

export async function removeApiKey(providerId: string): Promise<void> {
  const stored = await browser.storage.local.get(KEYS_KEY);
  const map = (stored?.[KEYS_KEY] ?? {}) as ApiKeyMap;
  delete map[providerId];
  await browser.storage.local.set({ [KEYS_KEY]: map });
}

export function maskKey(key: string | null): string | undefined {
  if (!key) return undefined;
  if (key.length <= 8) return `${key.slice(0, 2)}…`;
  return `${key.slice(0, 3)}…${key.slice(-4)}`;
}

/** 唯一的对外形状：无明文 Key */
export async function maskProvider(p: ProviderConfig): Promise<ProviderConfig> {
  const key = await getApiKey(p.id);
  return {
    ...p,
    hasKey: Boolean(key),
    ...(key ? { apiKeyMask: maskKey(key) } : {}),
  };
}

export async function listMaskedProviders(): Promise<ProviderConfig[]> {
  const s = await getSettings();
  return Promise.all(s.ai.providers.map((p) => maskProvider(p)));
}

/**
 * 给 UI 的 Settings：providers 现算 hasKey / apiKeyMask。
 *
 * `hasKey` 是派生字段，落库时恒为 false；如果直接把 getSettings() 的原始结构回给 UI，
 * 界面上「Key 已配置、连通性测试也通过」却一直显示「未配置 Key」。
 * 任何返回 Settings 的 handler 都必须走这里。
 */
export async function publicSettings(s: Settings): Promise<Settings> {
  const providers = await Promise.all(s.ai.providers.map((p) => maskProvider(p)));
  return { ...s, ai: { ...s.ai, providers } };
}

/** 校验 `${providerId}/${modelId}` 是否存在于设置中 */
export async function resolveModelRef(
  ref: string,
): Promise<{ provider: ProviderConfig; modelId: string } | null> {
  const s = await getSettings();
  const [providerId, ...rest] = ref.split('/');
  const modelId = rest.join('/');
  const provider = s.ai.providers.find((p) => p.id === providerId);
  if (!provider || !modelId) return null;
  return { provider, modelId };
}

export function assertConfigured(s: Settings): void {
  if (!s.ai.providers.length || !s.ai.defaultModelId) {
    throw new KeeperError('E_AI_NOT_CONFIGURED', '尚未配置 AI 服务');
  }
}
