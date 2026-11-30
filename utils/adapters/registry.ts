/**
 * L2 · 适配器注册表
 *
 * 设计取舍：ADR-04 原计划用 `import.meta.glob` 做懒加载，但 MV3 content script
 * 以经典脚本注入，`import()` 在 CS 上下文不可用（会抛 "Cannot use import statement"）。
 * 因此改为静态注册表：每个适配器只有几百字节配置，11 站合计仍是小体积；
 * 站点元信息与 match() 仍集中在 SITE_TABLE，新增站点只需加一条配置。
 */
import type { SiteKey } from '@/utils/shared/types';
import { SITE_KEYS } from '@/utils/shared/types';
import { isHostMatch } from '@/utils/shared/util';
import type { SiteAdapter } from './types';
import { adapter as deepseek } from './deepseek';
import { adapter as chatgpt } from './chatgpt';
import { adapter as doubao } from './doubao';
import { adapter as kimi } from './kimi';
import { adapter as yuanbao } from './yuanbao';
import { createGenericAdapter } from './generic';

const GENERIC_KEYS: SiteKey[] = ['qianwen', 'wenxin', 'chatglm', 'xinghuo', 'minimax', 'ima'];

/**
 * 有适配器的站点 = 可采集站点。
 * 「本地问答」（local）没有页面、没有选择器，不参与注册表 —— 但会话仍是 SiteKey。
 */
export type AdaptedSiteKey = Exclude<SiteKey, 'local'>;

const ADAPTER_MAP = {
  deepseek,
  chatgpt,
  doubao,
  kimi,
  yuanbao,
  ...(Object.fromEntries(GENERIC_KEYS.map((k) => [k, createGenericAdapter(k)])) as Record<
    Exclude<AdaptedSiteKey, 'deepseek' | 'chatgpt' | 'doubao' | 'kimi' | 'yuanbao'>,
    SiteAdapter
  >),
} as Record<AdaptedSiteKey, SiteAdapter>;

export const ADAPTERS: Record<AdaptedSiteKey, SiteAdapter> = ADAPTER_MAP;

/** 按 SiteKey 取（local 拿不到，返回 null） */
function lookup(site: string): SiteAdapter | undefined {
  return (ADAPTER_MAP as Record<string, SiteAdapter | undefined>)[site];
}

export function getAdapter(site: SiteKey): SiteAdapter | null {
  return lookup(site) ?? null;
}

/** 未命中返回 null；调用方据此置灰按钮（E_UNSUPPORTED_SITE） */
export function resolve(url: URL): { siteKey: SiteKey; adapter: SiteAdapter } | null {
  for (const key of SITE_KEYS) {
    const adapter = lookup(key);
    if (!adapter) continue;
    // match 必须接受新旧域名；老域名页面解析失败也不算「非支持站点」
    if (adapter.match(url) || adapter.hosts.some((h) => isHostMatch(url, h))) {
      return { siteKey: key, adapter };
    }
  }
  return null;
}

export function adapterVersions(): { site: SiteKey; version: number }[] {
  return SITE_KEYS.filter((k) => k !== 'local').map((k) => ({ site: k, version: lookup(k)?.version ?? 0 }));
}

export function importedAdapterCount(): number {
  return Object.values(ADAPTERS).filter(Boolean).length;
}
