/**
 * L3 · 站点管理
 */
import { browser } from 'wxt/browser';
import { KeeperError } from '@/utils/shared/errors';
import type { Account, SiteKey, SiteRow } from '@/utils/shared/types';
import type { AccountProbeResult } from '@/utils/shared/api-types';
import { SITE_TABLE } from '@/utils/shared/constants';
import { isPlaceholderAccountName, visibleAccounts } from '@/utils/shared/account';
import { sleep } from '@/utils/shared/util';
import { csRpc } from '@/utils/messaging/client';
import { broadcast } from '@/utils/messaging/ports';
import * as siteRepo from '@/utils/db/repos/sites';
import * as accountRepo from '@/utils/db/repos/accounts';

export async function listSites(sort: 'fixed' | 'recent' = 'fixed'): Promise<{ items: SiteRow[] }> {
  const rows = await siteRepo.list(sort);
  const accounts = await accountRepo.listAll();
  const bySite = new Map<SiteKey, Account[]>();
  for (const a of accounts) {
    const list = bySite.get(a.site) ?? [];
    list.push(a);
    bySite.set(a.site, list);
  }
  return {
    items: rows.map((r) => ({
      ...r,
      // 历史库里可能留着「未知账号」「X 默认账号」和换头像产生的重复行：
      // 展示层先收口，统计卡与表格都不会再把它们算成账号
      accounts: visibleAccounts(bySite.get(r.key) ?? []),
    })),
  };
}

/**
 * 探测到一个真实账号后，把同站点下同名的旧行和占位行清掉。
 * 不改名的话，同一个人的头像一变就是两个账号。
 */
async function pruneStaleAccounts(site: SiteKey, keep: Account): Promise<void> {
  const rows = await accountRepo.listBySite(site);
  const keepName = keep.displayName.trim().toLowerCase();
  const drop = rows
    .filter(
      (a) =>
        a.id !== keep.id &&
        (isPlaceholderAccountName(a.displayName) || a.displayName.trim().toLowerCase() === keepName),
    )
    .map((a) => a.id);
  if (!drop.length) return;
  await accountRepo.removeMany(drop);
}

/** 探测重试：SPA 首屏渲染昵称/头像常常要 2–5 秒，一次读不到就放弃会误报「未识别」 */
const PROBE_ATTEMPTS = 3;
const PROBE_GAP_MS = 1_200;

/**
 * 连续读几次页面身份，取「最可信」的那次。
 * 优先 已登录 + 有真实昵称；其次 已登录但昵称未识别；最后才是未登录。
 */
async function sniffIdentity(tabId: number): Promise<Account | null> {
  let best: Account | null = null;
  for (let i = 0; i < PROBE_ATTEMPTS; i += 1) {
    if (i > 0) await sleep(PROBE_GAP_MS);
    let got: Account | null = null;
    try {
      got = await csRpc<Account | null>(tabId, 'cs.detectAccount', undefined, { timeoutMs: 6_000 });
    } catch {
      // 内容脚本还没注入完（刚开的标签页常见）：下一轮再试
      continue;
    }
    if (got && rank(got) > rank(best)) best = got;
    // 已经拿到真实昵称，不用再等
    if (got?.isLoggedIn && !got.nameUncertain) break;
    // 明确未登录也是确定答案
    if (got && !got.isLoggedIn) break;
  }
  return best;
}

function rank(a: Account | null): number {
  if (!a) return 0;
  if (!a.isLoggedIn) return 1;
  return a.nameUncertain ? 2 : 3;
}

/** 探测账号：优先复用已打开标签，没有则后台新建探测后关闭 */
export async function probeAccount(site: SiteKey): Promise<AccountProbeResult> {
  const meta = SITE_TABLE[site];
  if (!meta) throw new KeeperError('E_INVALID_ARG', '未知站点');

  const tabs = await browser.tabs.query({});
  let tabId: number | null = null;
  let created = false;

  for (const t of tabs) {
    if (!t.url || typeof t.id !== 'number') continue;
    if (meta.hosts.some((h) => (t.url ?? '').includes(h))) {
      tabId = t.id;
      break;
    }
  }

  if (tabId === null) {
    const tab = await browser.tabs.create({ url: meta.url, active: false });
    if (typeof tab.id !== 'number') throw new KeeperError('E_NO_ACTIVE_TAB', '无法创建探测标签页');
    tabId = tab.id;
    created = true;
    await sleep(3_000);
  }

  try {
    const acc = await sniffIdentity(tabId);
    if (!acc) {
      // 一次都没读到：新建的页面没就绪算错误；已有的标签页保留原数据
      if (created) {
        throw new KeeperError('E_ADAPTER_MISSING', '探测页未就绪，请先在浏览器中打开该站点并登录');
      }
      return { accounts: visibleAccounts(await accountRepo.listBySite(site)), loggedIn: false };
    }

    // 明确未登录：把旧记录的登录态改掉，否则站点管理会一直挂着过期的账号名
    if (!acc.isLoggedIn) {
      await accountRepo.setLoggedIn(site, false);
      return { accounts: [], loggedIn: false };
    }

    // 已登录就一定要落库。昵称取不到也存（nameUncertain），
    // 这样界面显示「已登录（昵称未识别）」，而不是假装这个站点没登录
    const saved = await accountRepo.upsertDetected({
      id: acc.id,
      site,
      displayName: acc.displayName,
      ...(acc.avatarUrl ? { avatarUrl: acc.avatarUrl } : {}),
      isLoggedIn: true,
      ...(acc.nameUncertain ? { nameUncertain: true } : {}),
    });
    await pruneStaleAccounts(site, saved);
    await siteRepo.update(site, { adapterVersion: Math.max(1, (await siteRepo.get(site))?.adapterVersion ?? 0) });
    return {
      accounts: visibleAccounts(await accountRepo.listBySite(site)),
      loggedIn: true,
    };
  } finally {
    if (created && tabId !== null) {
      await browser.tabs.remove(tabId).catch(() => undefined);
    }
  }
}

export async function setSiteEnabled(site: SiteKey, enabled: boolean): Promise<SiteRow> {
  const row = await siteRepo.setEnabled(site, enabled);
  await broadcast('evt.health.changed', { site, health: row.health });
  return row;
}

export async function resetSiteHealth(site: SiteKey): Promise<SiteRow> {
  const row = await siteRepo.resetHealth(site);
  await broadcast('evt.health.changed', { site, health: row.health });
  return row;
}
