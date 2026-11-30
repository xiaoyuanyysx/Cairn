/**
 * L1 · sites repo
 * 行数 = SITE_TABLE 的站点数，首启初始化；健康度只由 captureLog 驱动（ARCHITECTURE §6.4）。
 */
import type { SiteHealth, SiteKey, SiteRow } from '@/utils/shared/types';
import { CAPTURE_SITE_META_LIST, SITE_TABLE } from '@/utils/shared/constants';
import { isoNow } from '@/utils/shared/util';
import { reqAsPromise } from '../idb';
import { readTx, writeTx } from '../tx';

export function defaultSiteRow(key: SiteKey): SiteRow {
  const meta = SITE_TABLE[key];
  return {
    key,
    name: meta.name,
    url: meta.url,
    enabled: true,
    adapterVersion: 0,
    lastCaptureAt: null,
    successCount: 0,
    failCount: 0,
    consecutiveEmpty: 0,
    health: 'normal',
    accounts: [],
  };
}

/** 首启补齐站点行（幂等）；顺带清掉已下线站点的配置行（历史会话数据不动） */
/**
 * 站点管理只列可采集站点。
 *
 * 「本地问答」也在 SITE_TABLE 里（会话需要一个 site 归属），但它不是平台：
 * 建了行就会出现在站点管理、被当成待登录站点探测账号。
 */
export async function ensureSeeded(): Promise<number> {
  return writeTx(['sites'], async (ctx) => {
    const store = ctx.store('sites');
    let created = 0;
    for (const meta of CAPTURE_SITE_META_LIST) {
      const exists = await reqAsPromise<SiteRow | undefined>(store.get(meta.key));
      if (!exists) {
        store.put(defaultSiteRow(meta.key));
        created++;
      }
    }
    // 站点表里已经没有的 key：只删这张元信息表里的行（enabled/health 之类），
    // 会话与消息保留，避免「暂时下线一个站点」变成删用户数据。
    const rows = await reqAsPromise<SiteRow[]>(store.getAll());
    for (const row of rows) {
      if (!(row.key in SITE_TABLE)) store.delete(row.key);
    }
    return created;
  });
}

export async function get(key: SiteKey): Promise<SiteRow | null> {
  return readTx(['sites'], async (ctx) => {
    const s = await reqAsPromise<SiteRow | undefined>(ctx.store('sites').get(key));
    return s ?? null;
  });
}

export async function list(sort: 'fixed' | 'recent' = 'fixed'): Promise<SiteRow[]> {
  return readTx(['sites'], async (ctx) => {
    const rows = await reqAsPromise<SiteRow[]>(ctx.store('sites').getAll());
    const byKey = new Map(rows.map((r) => [r.key, r]));
    const ordered = CAPTURE_SITE_META_LIST.map((m) => byKey.get(m.key) ?? defaultSiteRow(m.key));
    if (sort === 'recent') {
      ordered.sort((a, b) => (b.lastCaptureAt ?? '').localeCompare(a.lastCaptureAt ?? ''));
    }
    return ordered;
  });
}

export async function put(row: SiteRow): Promise<void> {
  await writeTx(['sites'], async (ctx) => {
    await reqAsPromise(ctx.store('sites').put(row));
  });
}

export async function update(key: SiteKey, patch: Partial<SiteRow>): Promise<SiteRow> {
  return writeTx(['sites'], async (ctx) => {
    const store = ctx.store('sites');
    const prev = (await reqAsPromise<SiteRow | undefined>(store.get(key))) ?? defaultSiteRow(key);
    const next: SiteRow = { ...prev, ...patch, key };
    store.put(next);
    return next;
  });
}

export async function setEnabled(key: SiteKey, enabled: boolean): Promise<SiteRow> {
  return update(key, { enabled, health: enabled ? 'normal' : 'disabled' });
}

/** 采集结果驱动健康度（result ∈ success | empty | error） */
export async function recordCaptureResult(
  key: SiteKey,
  result: 'success' | 'empty' | 'error',
  opts: { failThreshold: number; adapterVersion: number; emptyCounts?: boolean },
): Promise<SiteRow> {
  const failThreshold = Math.max(2, opts.failThreshold);
  return writeTx(['sites'], async (ctx) => {
    const store = ctx.store('sites');
    const prev = (await reqAsPromise<SiteRow | undefined>(store.get(key))) ?? defaultSiteRow(key);
    const now = isoNow();
    let next: SiteRow = { ...prev, adapterVersion: opts.adapterVersion };

    if (result === 'success') {
      next = {
        ...next,
        successCount: prev.successCount + 1,
        lastCaptureAt: now,
        consecutiveEmpty: 0,
        health: prev.enabled ? 'normal' : 'disabled',
      };
    } else if (result === 'empty') {
      // 只有 empty 累加 consecutiveEmpty（B.2 明确区分网络不可达）
      const empty = prev.consecutiveEmpty + 1;
      next = {
        ...next,
        failCount: prev.failCount + 1,
        consecutiveEmpty: empty,
        lastCaptureAt: now,
        health: prev.enabled ? (empty >= failThreshold ? 'warning' : prev.health) : 'disabled',
      };
    } else {
      next = {
        ...next,
        failCount: prev.failCount + 1,
        lastCaptureAt: now,
        health: prev.health,
      };
    }
    store.put(next);
    return next;
  });
}

export async function resetHealth(key: SiteKey): Promise<SiteRow> {
  return update(key, { consecutiveEmpty: 0, health: 'normal' });
}

export function isHealth(x: string): x is SiteHealth {
  return x === 'normal' || x === 'warning' || x === 'disabled';
}
