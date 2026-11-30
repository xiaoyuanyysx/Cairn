/**
 * L1 · IndexedDB schema（INTERFACES §4.1–§4.2）
 * DB_VERSION 单点常量；新增 store / index 必须同时写 migrations。
 */
import type { StoreName } from '@/utils/shared/types';

export const DB_NAME = 'aick';
export const DB_VERSION = 2;

export interface IndexDef {
  name: string;
  keyPath: string | string[];
  unique?: boolean;
  multiEntry?: boolean;
}

export interface StoreDef {
  keyPath: string | string[];
  indexes: IndexDef[];
}

export const STORES: Record<StoreName, StoreDef> = {
  conversations: {
    keyPath: 'id',
    indexes: [
      { name: 'bySiteAccountRemote', keyPath: ['site', 'accountId', 'remoteId'], unique: true },
      { name: 'byLastMessageAt', keyPath: 'lastMessageAt' },
      { name: 'bySite', keyPath: 'site' },
      { name: 'byCharCount', keyPath: 'charCount' },
      // 补充索引：conv.list 支持 sort=capturedAt（INTERFACES §3.3.4）
      { name: 'byCapturedAt', keyPath: 'capturedAt' },
    ],
  },
  messages: {
    keyPath: 'id',
    indexes: [
      { name: 'byConvOrder', keyPath: ['convId', 'order'] },
      { name: 'byConv', keyPath: 'convId' },
    ],
  },
  attachments: {
    keyPath: 'id',
    indexes: [
      { name: 'byConv', keyPath: 'convId' },
      { name: 'byMessage', keyPath: 'messageId' },
    ],
  },
  accounts: {
    keyPath: 'id',
    indexes: [
      { name: 'bySite', keyPath: 'site' },
      { name: 'byLastSeen', keyPath: 'lastSeenAt' },
    ],
  },
  sites: {
    keyPath: 'key',
    indexes: [{ name: 'byHealth', keyPath: 'health' }],
  },
  schemes: {
    keyPath: 'id',
    indexes: [{ name: 'byActive', keyPath: 'isActive' }],
  },
  categories: {
    keyPath: 'id',
    indexes: [
      { name: 'bySchemeName', keyPath: ['schemeId', 'name'], unique: true },
      { name: 'bySchemeOrder', keyPath: ['schemeId', 'order'] },
    ],
  },
  assignments: {
    keyPath: 'id',
    indexes: [
      { name: 'bySchemeConv', keyPath: ['schemeId', 'convId'], unique: true },
      { name: 'byConv', keyPath: 'convId' },
      { name: 'bySchemeLocked', keyPath: ['schemeId', 'locked'] },
    ],
  },
  exportState: {
    keyPath: 'convId',
    indexes: [{ name: 'byExportedAt', keyPath: 'exportedAt' }],
  },
  dailyStats: {
    keyPath: ['date', 'site'],
    indexes: [
      { name: 'byDate', keyPath: 'date' },
      { name: 'bySite', keyPath: 'site' },
    ],
  },
  aiJobs: {
    keyPath: 'id',
    indexes: [
      { name: 'byTypeStarted', keyPath: ['type', 'startedAt'] },
      { name: 'byStatus', keyPath: 'status' },
      { name: 'byStartedAt', keyPath: 'startedAt' },
    ],
  },
  actionItems: {
    keyPath: 'id',
    indexes: [
      { name: 'byStatusExtracted', keyPath: ['status', 'extractedAt'] },
      { name: 'byConv', keyPath: 'convId' },
    ],
  },
  intentLog: {
    keyPath: 'id',
    indexes: [{ name: 'byCreatedAt', keyPath: 'createdAt' }],
  },
  captureLog: {
    keyPath: 'id',
    indexes: [
      { name: 'bySiteAt', keyPath: ['site', 'at'] },
      { name: 'byAt', keyPath: 'at' },
    ],
  },
  dirHandles: {
    keyPath: 'key',
    indexes: [],
  },
  captureJobs: {
    keyPath: 'jobId',
    indexes: [{ name: 'byStatus', keyPath: 'status' }],
  },
  searchTerms: {
    keyPath: ['term', 'convId'],
    indexes: [
      { name: 'byTerm', keyPath: 'term' },
      { name: 'byConv', keyPath: 'convId' },
    ],
  },
  derivedCache: {
    keyPath: 'key',
    indexes: [{ name: 'byKind', keyPath: 'kind' }],
  },
  /** 插件内 AI 提问记录（v2 新增） */
  askLog: {
    keyPath: 'id',
    indexes: [{ name: 'byCreatedAt', keyPath: 'createdAt' }],
  },
};

export const STORE_NAMES = Object.keys(STORES) as StoreName[];
