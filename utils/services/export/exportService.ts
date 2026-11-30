/**
 * L3 · 落盘服务（ARCHITECTURE §6.5）
 *
 * - FSA 通道：写前校验权限；下载通道：不校验
 * - contentHash 未变则跳过（I3）
 * - manifest 内存副本 + 2s 防抖；批量导出结束强制 flush
 */
import { KeeperError, toApiError } from '@/utils/shared/errors';
import type {
  Account,
  CategoryRef,
  Conversation,
  ConversationSummary,
  ExportState,
  SiteKey,
} from '@/utils/shared/types';
import { SITE_KEYS, UNASSIGNED } from '@/utils/shared/types';
import type { DirStatus, ExportBatchResult, SyncResult } from '@/utils/shared/api-types';
import type { FsChannel } from '@/utils/fs/types';
import { createFsChannel, assertSafeRelPath } from '@/utils/fs';
import { isoNow, uuid } from '@/utils/shared/util';
import { getSettings, patchSettings } from '@/utils/settings/store';
import { broadcast, publish } from '@/utils/messaging/ports';
import { convRelPath, withConflictSuffix } from '@/utils/export/naming';
import {
  parseConversationBody,
  parseFrontMatter,
  parseFrontMatterFull,
  remoteKey,
  walkMarkdownFiles,
} from '@/utils/export/sync';
import { ManifestBuilder, writeAccounts } from '@/utils/export/manifest';
import { renderMarkdown } from '@/utils/export/markdown';
import * as convRepo from '@/utils/db/repos/conversations';
import * as msgRepo from '@/utils/db/repos/messages';
import * as attRepo from '@/utils/db/repos/attachments';
import * as accountRepo from '@/utils/db/repos/accounts';
import * as schemeRepo from '@/utils/db/repos/schemes';
import * as catRepo from '@/utils/db/repos/categories';
import * as assignRepo from '@/utils/db/repos/assignments';
import * as stateRepo from '@/utils/db/repos/exportState';
import { getDirHandle } from '@/utils/db/repos/exportState';
import { normalizeConversation } from '@/utils/adapters/normalize';
import type { RawConversation } from '@/utils/adapters/types';
import { siteDisplayName } from '@/utils/shared/constants';

/* ──────────────────────────── 目录绑定 ──────────────────────────── */

export async function bindDirectory(p: {
  handleKey: string;
  displayPath: string;
  channel: ExportState['channel'];
  subdir?: string;
}): Promise<void> {
  if (p.channel === 'fsa') {
    const rec = await getDirHandle(p.handleKey);
    if (!rec?.handle) {
      throw new KeeperError('E_DIR_NOT_BOUND', '目录句柄不存在，请重新选择目录');
    }
  } else if (p.channel !== 'downloads') {
    // 枚举外的取值直接拒绝，别把非法通道写进设置里留下隐性故障
    throw new KeeperError('E_INVALID_ARG', `不支持的保存通道：${String(p.channel)}`);
  }

  // subdir 是用户自由输入的，必须挡住 ../ 这类逃逸（下载通道会直接拼进文件名）
  const subdir = (p.subdir ?? '').trim();
  if (subdir) assertSafeRelPath(subdir);

  await patchSettings({
    directory: {
      handleKey: p.handleKey,
      displayPath: p.displayPath,
      channel: p.channel,
      ...(subdir ? { subdir } : {}),
    },
  });
  manifestCache.clear();
  batchTaken = null;
  await broadcast('evt.settings.changed', { keys: ['directory'] });
}

export async function unbindDirectory(): Promise<void> {
  // subdir 也要清掉：否则下载通道下 dirStatus 仍会判成「已绑定」（bound = Boolean(subdir)），
  // 用户点了「解绑」却发现状态没变。
  await patchSettings({ directory: { handleKey: '', displayPath: '', subdir: '' } });
  manifestCache.clear();
  batchTaken = null;
  await broadcast('evt.settings.changed', { keys: ['directory'] });
}

export async function dirStatus(): Promise<DirStatus> {
  const s = await getSettings();
  const bound = s.directory.channel === 'fsa' ? Boolean(s.directory.handleKey) : Boolean(s.directory.subdir);
  if (!bound) {
    return {
      bound: false,
      channel: s.directory.channel,
      displayPath: s.directory.displayPath,
      permission: s.directory.channel === 'downloads' ? 'granted' : 'prompt',
    };
  }
  try {
    const fs = await createFsChannel(s.directory);
    return {
      bound: true,
      channel: fs.kind,
      displayPath: s.directory.displayPath || fs.displayPath(),
      permission: await fs.permission(),
    };
  } catch (e) {
    return {
      bound: true,
      channel: s.directory.channel,
      displayPath: s.directory.displayPath,
      permission: toApiError(e).code === 'E_PERMISSION_DENIED' ? 'denied' : 'prompt',
    };
  }
}

/* ──────────────────────────── manifest 缓存 ──────────────────────────── */

const manifestCache = new Map<string, ManifestBuilder>();

/**
 * 批量导出会话：批量采集时每个会话都会调一次 `exportConversations([id])`。
 *
 * 每次调用原本都要做四件与「这一条会话」无关的事：
 *  - `createFsChannel`（FSA 句柄 + 权限查询）
 *  - `stateRepo.listExportStates()` 全量读一遍（只为了算重名后缀）
 *  - `JSON.stringify` 整个 manifest 并写盘
 *  - 重写 accounts.json
 *
 * 库里有几百上千条时，这些固定开销会随库变大而变慢，一条会话的落盘开销
 * 从几十毫秒涨到几百毫秒 —— 用户感知就是「越导越慢，后面几乎不动了」。
 * 批量模式把这些开销提到批次的头尾：状态表读一次、manifest 每 20 条刷一次。
 */
let batchDepth = 0;
let batchTaken: Map<string, string> | null = null;
let batchManifestDirty = false;
let batchPendingFlush = 0;
let lastFs: FsChannel | null = null;

export function beginExportBatch(): void {
  batchDepth += 1;
  for (const builder of manifestCache.values()) builder.setAutoWrite(false);
}

/** 结束批量：把攒着的索引一次写完（失败不影响采集结果） */
export async function endExportBatch(): Promise<void> {
  if (batchDepth > 0) batchDepth -= 1;
  if (batchDepth > 0) return;
  const dirty = batchManifestDirty;
  batchTaken = null;
  batchManifestDirty = false;
  batchPendingFlush = 0;
  for (const builder of manifestCache.values()) builder.setAutoWrite(true);
  if (!dirty) return;
  try {
    for (const builder of manifestCache.values()) await builder.flush();
    if (lastFs) await writeAccounts(lastFs, await accountRepo.listAll());
    await broadcast('evt.db.changed', { stores: ['exportState'] });
  } catch {
    /* 落盘索引失败不阻断：下次导出会重建 */
  }
}

async function takenMap(): Promise<Map<string, string>> {
  if (batchTaken) return batchTaken;
  const map = new Map((await stateRepo.listExportStates()).map((s) => [s.filePath, s.convId]));
  const loaded = map;
  if (batchDepth > 0) batchTaken = loaded;
  return loaded;
}

async function getManifest(fs: FsChannel, root: string): Promise<ManifestBuilder> {
  lastFs = fs;
  const key = `${fs.kind}:${root}`;
  const hit = manifestCache.get(key);
  if (hit) return hit;
  const builder = new ManifestBuilder(fs, root);
  await builder.load();
  // 批次中途才第一次用到索引（比如换了目录）：同样按批量模式处理
  builder.setAutoWrite(batchDepth === 0);
  manifestCache.set(key, builder);
  return builder;
}

/* ──────────────────────────── 单会话导出 ──────────────────────────── */

async function categoriesOf(convId: string, schemeId: string | null): Promise<CategoryRef[]> {
  if (!schemeId) return [UNASSIGNED];
  const a = await assignRepo.get(schemeId, convId);
  if (!a || !a.categoryIds.length) return [UNASSIGNED];
  const cats = await catRepo.listByScheme(schemeId);
  const map = new Map(cats.map((c) => [c.id, c]));
  const refs = a.categoryIds
    .map((id) => map.get(id))
    .filter((c): c is NonNullable<typeof c> => Boolean(c))
    .map((c) => ({ id: c.id, name: c.name, color: c.color }));
  return refs.length ? refs : [UNASSIGNED];
}

/** 该路径是否是 base 的 `-2` / `-3` 变体（判断「这个带后缀的名字是不是我自己以前用的」） */
function isConflictVariantOf(base: string, path: string): boolean {
  const stem = base.replace(/\.md$/, '');
  if (!path.startsWith(stem)) return false;
  return /^-\d+\.md$/.test(path.slice(stem.length));
}

/**
 * 同标题 + 同一分钟的两条会话会算出同一个文件名。
 * 不处理的话后写的会覆盖前一个，两条记录指向同一个文件 —— 也是「库与磁盘不同步」。
 * 这里按 exportState 的占用情况挑一个没被别的会话占用的名字（-2、-3…）。
 */
function resolveRelPath(
  conv: Conversation,
  prev: ExportState | null,
  taken: Map<string, string>,
): string {
  const base = convRelPath(conv);
  // 自己以前用过带后缀的名字就继续用，避免每次导出都换名
  if (prev?.filePath && prev.filePath !== base && isConflictVariantOf(base, prev.filePath)) {
    const owner = taken.get(prev.filePath);
    if (!owner || owner === conv.id) return prev.filePath;
  }
  const atBase = taken.get(base);
  if (!atBase || atBase === conv.id) return base;
  for (let n = 2; n <= 50; n++) {
    const alt = withConflictSuffix(base, n);
    const owner = taken.get(alt);
    if (!owner || owner === conv.id) return alt;
  }
  return base;
}

async function exportOne(
  fs: FsChannel,
  manifest: ManifestBuilder,
  conv: Conversation,
  opts: { force?: boolean; schemeId: string | null; taken: Map<string, string> },
): Promise<'written' | 'skipped'> {
  const prev = await stateRepo.getExportState(conv.id);
  const relPath = resolveRelPath(conv, prev, opts.taken);

  // 跳过条件必须同时满足「hash 未变」和「文件真的还在原位置」：
  // - 用户在资源管理器里删了文件 → 以前会永远 skip，表现为「库里已落盘、文件夹里没有」
  // - 标题/时间变了导致文件名变了 → 以前也会 skip，旧名字的文件一直留着
  if (!opts.force && prev && prev.exportedHash === conv.contentHash && prev.filePath === relPath) {
    const stillThere = fs.canVerify ? await fs.exists(prev.filePath).catch(() => true) : true;
    if (stillThere) return 'skipped';
  }

  const [messages, attachments, categories, account] = await Promise.all([
    msgRepo.listByConv(conv.id),
    attRepo.listByConv(conv.id),
    categoriesOf(conv.id, opts.schemeId),
    accountRepo.get(conv.accountId),
  ]);

  const content = renderMarkdown({
    conv,
    messages,
    attachments,
    categories,
    accountName: account?.displayName ?? '未知账号',
    exportedAt: isoNow(),
  });

  await fs.write(relPath, content);

  // 标题/日期变化导致文件名变化：删除旧文件，避免重复
  if (prev && prev.filePath && prev.filePath !== relPath) {
    try {
      await fs.remove(prev.filePath);
    } catch {
      /* 旧文件删除失败不阻断 */
    }
  }

  await stateRepo.putExportState({
    convId: conv.id,
    exportedHash: conv.contentHash,
    exportedAt: isoNow(),
    filePath: relPath,
    channel: fs.kind,
  });

  // 维护「路径 → convId」占用表：同批次后续会话再撞名时会自动加后缀
  opts.taken.set(relPath, conv.id);
  if (prev?.filePath && prev.filePath !== relPath) opts.taken.delete(prev.filePath);

  manifest.upsert(conv, relPath, categories, account?.displayName);
  return 'written';
}

/* ──────────────────────────── 批量导出 ──────────────────────────── */

/**
 * 并发采集时，多个标签页会同时把各自采到的会话落盘。
 *
 * 导出要维护「文件名占用表 / manifest」这类**全局**状态，交错执行会让两条
 * 同标题、同一分钟的会话抢到同一个文件名（后写的把前一个覆盖）。导出本身只有
 * 几十毫秒，串起来不影响并发采集的整体速度 —— 采集（翻屏）才是大头。
 */
let exportChain: Promise<unknown> = Promise.resolve();

export async function exportConversations(
  convIds: string[],
  opts: { force?: boolean } = {},
): Promise<ExportBatchResult> {
  const run = exportChain.then(
    () => exportBatch(convIds, opts),
    () => exportBatch(convIds, opts),
  );
  exportChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function exportBatch(
  convIds: string[],
  opts: { force?: boolean } = {},
): Promise<ExportBatchResult> {
  const settings = await getSettings();
  const fs = await createFsChannel(settings.directory); // 未绑定 → E_DIR_NOT_BOUND
  if (!(await fs.isAvailable())) {
    throw new KeeperError('E_UNSUPPORTED_BROWSER', '当前浏览器不支持该落盘方式');
  }
  if ((await fs.permission()) !== 'granted') {
    throw new KeeperError('E_PERMISSION_DENIED', '目录权限已失效，请重新授权');
  }

  const manifest = await getManifest(fs, settings.directory.displayPath || fs.displayPath());
  const scheme = await schemeRepo.active();

  const result: ExportBatchResult = { total: convIds.length, written: 0, skipped: 0, failed: [], manifestUpdated: false };
  const convs = await convRepo.listByIds(convIds);
  // 文件名占用表：同标题同分钟的会话不能写到同一个文件
  const taken = await takenMap();

  for (let i = 0; i < convs.length; i++) {
    const conv = convs[i]!;
    try {
      const outcome = await exportOne(fs, manifest, conv, {
        force: opts.force,
        schemeId: scheme?.id ?? null,
        taken,
      });
      if (outcome === 'written') result.written++;
      else result.skipped++;
    } catch (e) {
      result.failed.push({ convId: conv.id, code: toApiError(e).code });
    }
    publish('export', 'evt.export.progress', {
      done: i + 1,
      total: convs.length,
      currentTitle: conv.title,
    });
  }

  if (result.written > 0) {
    if (batchDepth > 0) {
      // 批量模式：索引攒到最后（或每 20 条）写一次，别每条都重写整个 manifest
      batchManifestDirty = true;
      batchPendingFlush += result.written;
      result.manifestUpdated = true;
      if (batchPendingFlush >= 20) {
        batchPendingFlush = 0;
        await manifest.flush().catch(() => undefined);
      }
    } else {
      await manifest.flush();
      result.manifestUpdated = true;
      const accounts = await accountRepo.listAll();
      if (accounts.length) await writeAccounts(fs, accounts).catch(() => undefined);
      await broadcast('evt.db.changed', { stores: ['exportState'] });
    }
  }

  publish('export', 'evt.export.done', result);
  return result;
}

/** 权限恢复后补写落盘失败的会话 */
export async function flushPending(limit = 50): Promise<ExportBatchResult> {
  const { ids } = await stateRepo.listPendingIds(limit);
  if (!ids.length) {
    return { total: 0, written: 0, skipped: 0, failed: [], manifestUpdated: false };
  }
  return exportConversations(ids);
}

export async function pendingConversations(limit = 50): Promise<{ items: ConversationSummary[]; total: number }> {
  const { ids, total } = await stateRepo.listPendingIds(limit);
  const convs = await convRepo.listByIds(ids);
  const scheme = await schemeRepo.active();
  const cats = scheme ? await catRepo.listByScheme(scheme.id) : [];
  const catMap = new Map(cats.map((c) => [c.id, { id: c.id, name: c.name, color: c.color }]));

  const items: ConversationSummary[] = [];
  for (const c of convs) {
    const a = scheme ? await assignRepo.get(scheme.id, c.id) : null;
    const categories: CategoryRef[] =
      a && a.categoryIds.length
        ? a.categoryIds.map((id) => catMap.get(id)).filter((x): x is CategoryRef => Boolean(x))
        : [UNASSIGNED];
    items.push({
      id: c.id,
      site: c.site,
      accountId: c.accountId,
      title: c.title,
      lastMessageAt: c.lastMessageAt,
      messageCount: c.messageCount,
      charCount: c.charCount,
      sourceDeleted: c.sourceDeleted,
      categories,
      locked: a?.locked ?? false,
      exported: false,
    });
  }
  return { items, total };
}

/** 分类变更后主动刷新 front matter（PRD FR-K3） */
export async function refreshFrontMatter(convIds: string[]): Promise<{ updated: number }> {
  const batch = await exportConversations(convIds, { force: true });
  return { updated: batch.written };
}

/** 全量重建 manifest：只登记**真正落过盘**的会话，别把没文件的会话也写进索引 */
export async function rebuildManifest(): Promise<{ total: number; bytes: number }> {
  const settings = await getSettings();
  const fs = await createFsChannel(settings.directory);
  const scheme = await schemeRepo.active();
  const states = await stateRepo.listExportStates();
  const stateMap = new Map(states.map((s) => [s.convId, s.filePath]));
  const convs = await convRepo.listByIds(states.map((s) => s.convId));

  const entries: { conv: Conversation; filePath: string; categories: CategoryRef[]; accountName?: string }[] = [];
  for (const conv of convs) {
    const filePath = stateMap.get(conv.id);
    if (!filePath) continue;
    const account = await accountRepo.get(conv.accountId);
    entries.push({
      conv,
      filePath,
      categories: await categoriesOf(conv.id, scheme?.id ?? null),
      accountName: account?.displayName,
    });
  }

  const root = settings.directory.displayPath || fs.displayPath();
  const manifest = new ManifestBuilder(fs, root);
  const res = await manifest.rebuild(entries);
  manifestCache.set(`${fs.kind}:${root}`, manifest);
  return res;
}

/** 短哈希（FNV-1a）：给「导入的账号」造一个稳定 id */
function shortHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

/**
 * 「换电脑后恢复库」用的账号。
 *
 * IndexedDB 是跟着浏览器配置走的，换台电脑就是空的 —— 文件里的
 * `account:` 是唯一能还原账号归属的线索。没有这条记录时，会话列表虽然
 * 还能按站点筛，但详情页的账号名会退化成「未知账号」。
 */
/** 一次同步里 127 个文件都是同一个账号：别为每个文件各查一遍库 */
const importAccountCache = new Map<string, Account>();

async function ensureImportAccount(site: SiteKey, name?: string): Promise<Account> {
  const raw = (name ?? '').trim();
  const displayName = raw && raw !== '未知账号' ? raw : `${siteDisplayName(site)} 历史导入`;
  const id = `${site}:import:${shortHash(displayName)}`;
  const cached = importAccountCache.get(id);
  if (cached) return cached;
  const existing = await accountRepo.get(id).catch(() => null);
  if (existing) {
    importAccountCache.set(id, existing);
    return existing;
  }
  const now = isoNow();
  const acc: Account = {
    id,
    site,
    displayName,
    isLoggedIn: false,
    detectedAt: now,
    lastSeenAt: now,
  };
  await accountRepo.put(acc).catch(() => undefined);
  importAccountCache.set(id, acc);
  return acc;
}

export interface ImportFileResult {
  conv: Conversation | null;
  /** 失败原因（用于汇总提示，不再一律算成「孤儿文件」） */
  reason?: string;
}

/**
 * 用磁盘上的一个 .md 把会话**重建**回索引。
 *
 * 场景：换电脑 / 清过浏览器数据 / 重装插件。这时 IndexedDB 里一条会话都没有，
 * 但用户手里有几百个导出好的文件 —— 以前同步只会报「N 个文件在库里找不到对应会话」，
 * 等于告诉用户「文件都在，但用不了」。现在直接按 front matter + 正文把会话、
 * 消息、落盘记录一起建回来。
 *
 * 只重建「本来就是我们写出的文件」：front matter 里必须有合法的 site 和 remote_id，
 * 用户自己丢进来的笔记一律跳过。
 */
export async function importConversationFromText(p: {
  text: string;
  filePath: string;
  channel: ExportState['channel'];
}): Promise<ImportFileResult> {
  const fm = parseFrontMatterFull(p.text);
  const site = fm.site as SiteKey | undefined;
  if (!site || !SITE_KEYS.includes(site)) return { conv: null, reason: '不是本插件导出的文件' };
  if (!fm.remoteId) return { conv: null, reason: '缺少远程会话 id' };

  const turns = parseConversationBody(p.text);
  if (!turns.length) return { conv: null, reason: '文件里没有可还原的消息' };

  const account = await ensureImportAccount(site, fm.account);
  const firstAsk = turns.find((t) => t.role === 'user')?.content ?? '';
  const raw: RawConversation = {
    remoteId: fm.remoteId,
    remoteIdSource: 'url',
    title: fm.title || firstAsk.slice(0, 30) || '未命名会话',
    url: fm.url || '',
    ...(fm.model ? { model: fm.model } : {}),
    ...(fm.createdAt ? { createdAt: fm.createdAt } : {}),
    ...(fm.lastMessageAt ? { lastMessageAt: fm.lastMessageAt } : {}),
    turns: turns.map((t) => ({
      role: t.role,
      content: t.content,
      ...(t.createdAt ? { createdAt: t.createdAt } : {}),
    })),
    ...(fm.snapshot ? { snapshot: true } : {}),
    ...(fm.recovered ? { recovered: true } : {}),
  };

  const { conv, messages } = await normalizeConversation({
    raw,
    site,
    accountId: account.id,
    adapterVersion: fm.adapterVersion ?? 1,
    partial: false,
    capturedAt: isoNow(),
  });

  await convRepo.put(conv);
  await msgRepo.replaceAll(conv.id, messages);
  await stateRepo.putExportState({
    convId: conv.id,
    // 文件就是这条会话的当前内容：记下 hash，下次「补落盘」不会白重写一遍
    exportedHash: conv.contentHash,
    exportedAt: isoNow(),
    filePath: p.filePath,
    channel: p.channel,
  });
  return { conv };
}

/**
 * 磁盘 ↔ 索引 同步（「本地文档库」与真实文件夹对齐）
 *
 * 处理四类漂移：
 * 1. 索引有、文件被删 → 删掉落后的 exportState，让它回到「待落盘」，下次采集/补落盘会重写
 * 2. 文件被移到别的子目录 → 在磁盘上按 front matter 的 site+remote_id 找回来，更新索引路径
 * 3. 文件名过期（标题/最后对话时间变过）→ 按当前命名规则重写并删旧文件
 * 4. 磁盘有、索引没有（删过库、换过电脑）→ 能匹配回会话就重新登记；
 *    匹配不上就**按文件重建会话**（换电脑的场景，文件是唯一真相）
 *
 * 只处理 FSA 通道；downloads 通道没有目录句柄，无法核对。
 */
export async function syncDirectory(opts: { assumeGranted?: boolean } = {}): Promise<SyncResult> {
  const settings = await getSettings();
  // 同步会删/改 exportState（索引漂移修复），批量模式里缓存的占用表随之失效
  batchTaken = null;
  const fs = await createFsChannel(settings.directory);
  const empty: SyncResult = {
    supported: fs.canVerify,
    permission: 'granted',
    checked: 0,
    scanned: 0,
    missing: 0,
    relocated: 0,
    renamed: 0,
    adopted: 0,
    imported: 0,
    importFailed: 0,
    orphaned: 0,
    orphanFiles: [],
  };
  if (!fs.canVerify) {
    return { ...empty, supported: false, permission: await fs.permission().catch(() => 'granted') };
  }
  const probed = await fs.permission();
  // 页面侧刚确认过 granted 时，SW 的权限视图可能还没同步，允许带着这个提示继续
  const permission = probed === 'granted' || opts.assumeGranted ? 'granted' : probed;
  if (permission !== 'granted') return { ...empty, permission };

  const states = await stateRepo.listExportStates();
  const convs = await convRepo.listByIds(states.map((s) => s.convId));
  const convMap = new Map(convs.map((c) => [c.id, c]));

  /* 1. 磁盘实况：扫出所有 .md，挑出索引里没有的「可疑文件」 */
  const disk = await walkMarkdownFiles(fs);
  const indexedPaths = new Set(states.map((s) => s.filePath));
  const orphanPool = disk.filter((p) => !indexedPaths.has(p));

  // 只读前 600 个候选的 front matter：正常漂移不会有这么多，超出的只统计不解析。
  // 上限从 200 提到 600 是因为「换电脑恢复库」时整个目录都是孤儿文件，
  // 200 之后的部分会被当成「无法核对」，用户看到的就是「还有一堆文件不认」。
  const ORPHAN_PARSE_CAP = 600;
  const orphanByKey = new Map<string, string>();
  /** 已经读进内存的文件内容：恢复时要按正文重建，别为了省事再读一遍磁盘 */
  const orphanText = new Map<string, string>();
  const unknown: string[] = [];
  for (const p of orphanPool.slice(0, ORPHAN_PARSE_CAP)) {
    let text: string;
    try {
      text = await fs.read(p);
    } catch {
      continue;
    }
    orphanText.set(p, text);
    const info = parseFrontMatter(text);
    if (!info.site || !info.remoteId) {
      unknown.push(p); // 用户自己放进来的 md，不动
      continue;
    }
    const key = remoteKey(info.site, info.remoteId);
    if (!orphanByKey.has(key)) orphanByKey.set(key, p);
  }
  const unscanned = orphanPool.slice(ORPHAN_PARSE_CAP);

  /* 2. 逐条核对索引：文件还在吗？路径还是当前命名吗？ */
  const missingIds: string[] = [];
  const renameIds: string[] = [];
  let relocated = 0;
  for (const st of states) {
    const conv = convMap.get(st.convId);
    let there: boolean;
    try {
      there = await fs.exists(st.filePath);
    } catch {
      // 权限/IO 读不到 ≠ 文件被删：保持记录不动，避免一次误判清空整个索引
      continue;
    }
    if (there) {
      const base = conv ? convRelPath(conv) : '';
      // `-2` 这类重名后缀是正常状态，不算「名字过期」，否则每次同步都会白重写一遍
      if (conv && st.filePath !== base && !isConflictVariantOf(base, st.filePath)) {
        renameIds.push(st.convId);
      }
      continue;
    }
    const key = conv ? remoteKey(conv.site, conv.remoteId) : '';
    const moved = key ? orphanByKey.get(key) : undefined;
    if (moved) {
      await stateRepo.putExportState({ ...st, filePath: moved, exportedAt: isoNow() });
      orphanByKey.delete(key);
      indexedPaths.add(moved);
      relocated++;
      continue;
    }
    missingIds.push(st.convId);
  }
  if (missingIds.length) {
    await stateRepo.deleteExportState(missingIds);
    await broadcast('evt.db.changed', { stores: ['exportState'] });
  }

  /* 3. 磁盘上多出来的文件：能匹配回会话就重新登记，匹配不上就按文件重建 */
  let adopted = 0;
  let imported = 0;
  let importFailed = 0;
  let leftover = 0;
  const leftoverPaths: string[] = [];
  if (orphanByKey.size) {
    const all = await convRepo.listAll();
    const byRemote = new Map<string, Conversation>();
    for (const c of all) {
      const k = remoteKey(c.site, c.remoteId);
      if (!byRemote.has(k)) byRemote.set(k, c);
    }
    const liveStates = await stateRepo.listExportStates();
    const hasState = new Set(liveStates.map((s) => s.convId));
    /** 一次同步最多重建多少条：换电脑时整个目录都是孤儿，别把 SW 拖到超时 */
    const IMPORT_CAP = 400;
    for (const [key, p] of orphanByKey) {
      const conv = byRemote.get(key);
      if (conv && hasState.has(conv.id)) {
        // 会话和落盘记录都在，文件却是「索引里没有的路径」：多半是重名副本，不动它
        leftover++;
        leftoverPaths.push(p);
        continue;
      }
      if (conv) {
        await stateRepo.putExportState({
          convId: conv.id,
          // 不知道文件内容是否最新：置空，下一次采集会重写（但不影响「已落盘」展示）
          exportedHash: '',
          exportedAt: isoNow(),
          filePath: p,
          channel: fs.kind,
        });
        hasState.add(conv.id);
        adopted++;
        continue;
      }
      /**
       * 库里没有这条会话 —— 换电脑 / 清过浏览器数据 / 重装插件都是这个状态。
       * 以前这里只会计进 orphaned（用户看到「127 个文件在库里找不到对应会话」，
       * 然后没有任何办法把它们用起来）。现在直接用文件重建。
       */
      if (imported + importFailed >= IMPORT_CAP) {
        leftover++;
        leftoverPaths.push(p);
        continue;
      }
      const text = orphanText.get(p) ?? (await fs.read(p).catch(() => null));
      if (!text) {
        importFailed++;
        continue;
      }
      try {
        const res = await importConversationFromText({ text, filePath: p, channel: fs.kind });
        if (res.conv) imported++;
        else {
          importFailed++;
          leftoverPaths.push(p);
        }
      } catch {
        importFailed++;
      }
    }
  }

  /* 4. 文件名过期：按新名字重写，exportOne 会顺手删掉旧文件 */
  let renamed = 0;
  if (renameIds.length) {
    const batch = await exportConversations(renameIds.slice(0, 200), { force: true }).catch(() => null);
    renamed = batch?.written ?? 0;
  }

  /* 索引变动后重建 manifest，否则外部阅读器看到的还是旧清单 */
  if (missingIds.length || relocated || adopted || imported) {
    await rebuildManifest().catch(() => undefined);
  }
  // 恢复出来的会话要立刻出现在侧边栏/看板上，不能等用户手动刷新
  if (imported) {
    await broadcast('evt.db.changed', { stores: ['conversations', 'messages', 'exportState'] });
  }

  const orphaned = unknown.length + unscanned.length + leftover;
  return {
    supported: true,
    permission,
    checked: states.length,
    scanned: disk.length,
    missing: missingIds.length,
    relocated,
    renamed,
    adopted,
    orphaned,
    orphanFiles: [...unknown, ...leftoverPaths, ...unscanned].slice(0, 10),
    imported,
    importFailed,
  };
}

/** P2：目录迁移（先保留接口，避免 UI 出现「按钮无效」） */
export async function migrateFiles(_p?: { handleKey: string; displayPath: string }): Promise<{ jobId: string }> {
  throw new KeeperError('E_METHOD_NOT_FOUND', '目录迁移将在后续版本提供');
}
