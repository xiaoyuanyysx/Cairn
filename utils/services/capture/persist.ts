/**
 * L3 · 采集入库：一次业务操作 = 一个 readwrite 事务（INTERFACES §4.3）
 * 涉及 conversations + messages + attachments + captureLog + dailyStats + searchTerms。
 */
import type {
  Attachment,
  CaptureLog,
  Conversation,
  Message,
  SearchTerm,
  SiteKey,
} from '@/utils/shared/types';
import { withTx } from '@/utils/db/tx';
import { reqAsPromise } from '@/utils/db/idb';
import { buildTerms } from '@/utils/stats/search';

export interface PersistInput {
  conv: Conversation;
  messages: Message[];
  attachments: Attachment[];
  log: CaptureLog;
  existing: Conversation | null;
  /** 首轮提问，用于建索引 */
  firstQuery?: string;
}

function deltaStats(existing: Conversation | null, conv: Conversation) {
  if (!existing) {
    return { convCount: 1, msgCount: conv.messageCount, charCount: conv.charCount };
  }
  return {
    convCount: 0,
    msgCount: conv.messageCount - existing.messageCount,
    charCount: conv.charCount - existing.charCount,
  };
}

export async function persistCapture(input: PersistInput): Promise<void> {
  const { conv, messages, attachments, log, existing } = input;
  const date = conv.capturedAt.slice(0, 10);

  await withTx(
    ['conversations', 'messages', 'attachments', 'captureLog', 'dailyStats', 'searchTerms'],
    'readwrite',
    async (ctx) => {
      // I1：唯一索引 (site+accountId+remoteId)。先按索引查，避免重复插入。
      const uniqueIdx = ctx.store('conversations').index('bySiteAccountRemote');
      const same = await reqAsPromise<Conversation | undefined>(
        uniqueIdx.get([conv.site, conv.accountId, conv.remoteId]),
      );
      const finalConv: Conversation = same && same.id !== conv.id ? { ...conv, id: same.id } : conv;
      ctx.store('conversations').put(finalConv);

      // messages：整体覆盖（FR-C4），主键 convId:order
      const msgStore = ctx.store('messages');
      const oldMsgKeys = await reqAsPromise<IDBValidKey[]>(
        msgStore.index('byConv').getAllKeys(IDBKeyRange.only(finalConv.id)),
      );
      for (const k of oldMsgKeys) msgStore.delete(k);
      for (const m of messages) {
        msgStore.put({ ...m, convId: finalConv.id, id: `${finalConv.id}:${m.order}` });
      }

      // attachments
      const attStore = ctx.store('attachments');
      const oldAttKeys = await reqAsPromise<IDBValidKey[]>(
        attStore.index('byConv').getAllKeys(IDBKeyRange.only(finalConv.id)),
      );
      for (const k of oldAttKeys) attStore.delete(k);
      for (const a of attachments) {
        attStore.put({
          ...a,
          convId: finalConv.id,
          messageId: `${finalConv.id}:${a.messageId.split(':').pop()}`,
        });
      }

      // captureLog（只存元数据）
      ctx.store('captureLog').put(log);

      // dailyStats 增量（ADR-06）
      const d = deltaStats(existing, finalConv);
      if (d.convCount || d.msgCount || d.charCount) {
        const statStore = ctx.store('dailyStats');
        const prev =
          (await reqAsPromise<{ date: string; site: SiteKey; convCount: number; msgCount: number; charCount: number } | undefined>(
            statStore.get([date, finalConv.site]),
          )) ?? { date, site: finalConv.site, convCount: 0, msgCount: 0, charCount: 0 };
        statStore.put({
          date,
          site: finalConv.site,
          convCount: Math.max(0, prev.convCount + d.convCount),
          msgCount: Math.max(0, prev.msgCount + d.msgCount),
          charCount: Math.max(0, prev.charCount + d.charCount),
        });
      }

      // 倒排索引
      const termStore = ctx.store('searchTerms');
      const oldTermKeys = await reqAsPromise<IDBValidKey[]>(
        termStore.index('byConv').getAllKeys(IDBKeyRange.only(finalConv.id)),
      );
      for (const k of oldTermKeys) termStore.delete(k);
      const terms = buildTerms({
        convId: finalConv.id,
        title: finalConv.title,
        firstQuery: input.firstQuery,
        contents: messages.slice(0, 6).map((m) => m.content),
      });
      for (const t of terms) {
        termStore.put({ term: t.term, convId: finalConv.id, weight: t.weight } satisfies SearchTerm);
      }
    },
  );
}
