/**
 * L2 · manifest.json / accounts.json 维护（INTERFACES §8.3–§8.4）
 *
 * 内存副本 + 2s 防抖写盘；SW 每次唤醒先 load() 再接管，
 * 防止内存副本丢失导致索引缺项。
 */
import type { Account, CategoryRef, Conversation } from '@/utils/shared/types';
import { LIMITS } from '@/utils/shared/constants';
import { isoNow } from '@/utils/shared/util';
import type { FsChannel } from '@/utils/fs/types';
import { ACCOUNTS_FILE, MANIFEST_FILE } from './naming';

export const MANIFEST_VERSION = 1;

export interface ManifestItem {
  id: string;
  site: Conversation['site'];
  remoteId: string;
  title: string;
  lastMessageAt: string;
  file: string;
  charCount: number;
  messageCount: number;
  categories: string[];
  sourceDeleted: boolean;
}

export interface ManifestFile {
  version: number;
  generatedAt: string;
  root: string;
  total: number;
  sites: Record<string, { count: number; accounts: string[]; lastCaptureAt: string }>;
  conversations: ManifestItem[];
}

export class ManifestBuilder {
  private entries = new Map<string, ManifestItem>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writing: Promise<unknown> = Promise.resolve();
  private accountsBySite = new Map<string, Set<string>>();
  private lastCaptureAt = new Map<string, string>();
  /**
   * 是否允许「改一条就排一次写盘」。
   *
   * 批量采集时每条会话都会 upsert 一次，防抖 2 秒在「一条几秒」的节奏下等于
   * 每条都整份重写一次索引 —— 库里上千条时这部分比采集本身还慢。
   * 批量模式下关掉自动写，由调用方在批次结束（或每 N 条）显式 flush。
   */
  private autoWrite = true;

  constructor(
    private readonly fs: FsChannel,
    private readonly root: string,
  ) {}

  async load(): Promise<void> {
    try {
      const raw = await this.fs.read(MANIFEST_FILE);
      const parsed = JSON.parse(raw) as ManifestFile;
      if (parsed?.version !== MANIFEST_VERSION) return;
      for (const item of parsed.conversations ?? []) this.entries.set(item.id, item);
      for (const [site, agg] of Object.entries(parsed.sites ?? {})) {
        this.accountsBySite.set(site, new Set(agg.accounts ?? []));
        this.lastCaptureAt.set(site, agg.lastCaptureAt);
      }
    } catch {
      // 缺失或损坏：从空索引开始，阅读器会回退扫描 .md
    }
  }

  get size(): number {
    return this.entries.size;
  }

  upsert(conv: Conversation, filePath: string, categories: CategoryRef[], accountName?: string): void {
    this.entries.set(conv.id, {
      id: conv.id,
      site: conv.site,
      remoteId: conv.remoteId,
      title: conv.title,
      lastMessageAt: conv.lastMessageAt.slice(0, 10),
      file: filePath,
      charCount: conv.charCount,
      messageCount: conv.messageCount,
      categories: categories.filter((c) => c.id !== '').map((c) => c.name),
      sourceDeleted: conv.sourceDeleted,
    });
    if (accountName) {
      const set = this.accountsBySite.get(conv.site) ?? new Set<string>();
      set.add(accountName);
      this.accountsBySite.set(conv.site, set);
    }
    this.lastCaptureAt.set(conv.site, isoNow());
    this.schedule();
  }

  remove(convId: string): void {
    if (this.entries.delete(convId)) this.schedule();
  }

  schedule(): void {
    if (!this.autoWrite) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, LIMITS.MANIFEST_DEBOUNCE_MS);
  }

  /** 批量模式开关：关掉后不再自动写盘，交给调用方显式 flush */
  setAutoWrite(on: boolean): void {
    this.autoWrite = on;
    if (!on && this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private build(): ManifestFile {
    const items = [...this.entries.values()].sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt));
    const sites: ManifestFile['sites'] = {};
    for (const item of items) {
      const agg = sites[item.site] ?? {
        count: 0,
        accounts: [...(this.accountsBySite.get(item.site) ?? [])],
        lastCaptureAt: this.lastCaptureAt.get(item.site) ?? '',
      };
      agg.count += 1;
      sites[item.site] = agg;
    }
    return {
      version: MANIFEST_VERSION,
      generatedAt: isoNow(),
      root: this.root,
      total: items.length,
      sites,
      conversations: items,
    };
  }

  /** 串行写：同一时刻最多一个写操作（INTERFACES §8.3） */
  async flush(): Promise<{ total: number; bytes: number }> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const content = JSON.stringify(this.build(), null, 2);
    const run = this.writing.then(() => this.fs.write(MANIFEST_FILE, content));
    this.writing = run.catch(() => undefined);
    const { bytes } = await run;
    return { total: this.entries.size, bytes };
  }

  /** 全量重建（导出服务在首次绑定目录 / 索引损坏时调用） */
  async rebuild(convs: { conv: Conversation; filePath: string; categories: CategoryRef[]; accountName?: string }[]): Promise<{ total: number; bytes: number }> {
    this.entries.clear();
    for (const c of convs) {
      this.entries.set(c.conv.id, {
        id: c.conv.id,
        site: c.conv.site,
        remoteId: c.conv.remoteId,
        title: c.conv.title,
        lastMessageAt: c.conv.lastMessageAt.slice(0, 10),
        file: c.filePath,
        charCount: c.conv.charCount,
        messageCount: c.conv.messageCount,
        categories: c.categories.filter((x) => x.id !== '').map((x) => x.name),
        sourceDeleted: c.conv.sourceDeleted,
      });
      if (c.accountName) {
        const set = this.accountsBySite.get(c.conv.site) ?? new Set<string>();
        set.add(c.accountName);
        this.accountsBySite.set(c.conv.site, set);
      }
    }
    return this.flush();
  }

  toJSON(): ManifestFile {
    return this.build();
  }
}

export async function writeAccounts(fs: FsChannel, accounts: Account[]): Promise<void> {
  const payload = {
    version: MANIFEST_VERSION,
    generatedAt: isoNow(),
    accounts: accounts.map((a) => ({
      id: a.id,
      site: a.site,
      displayName: a.displayName,
      lastSeenAt: a.lastSeenAt,
    })),
  };
  await fs.write(ACCOUNTS_FILE, JSON.stringify(payload, null, 2));
}
