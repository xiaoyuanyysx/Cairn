/**
 * L3 · 插件内提问归档
 *
 * 「问我已沉淀的对话」的每一次问答，同时落两处：
 *  1. askLog：问题 / 回答 / 引用 / 花费的快照，AI 沉淀页的「提问记录」用它；
 *  2. conversations（site = 'local'）：一条真正的会话，能进对话库、被分类、
 *     导出成 md、被倒排索引检索 —— 否则「我也问过这个问题」永远搜不到。
 *
 * 会话 id 由 jobId 派生，重复归档只会覆盖，不会产生两份。
 */
import type {
  Account,
  AskRecord,
  Conversation,
  IntentVerdict,
  Message,
  SiteKey,
} from '@/utils/shared/types';
import { LOCAL_SITE } from '@/utils/shared/constants';
import { isoNow, sha256Hex, uuid } from '@/utils/shared/util';
import { withTx } from '@/utils/db/tx';
import { reqAsPromise } from '@/utils/db/idb';
import { buildTerms } from '@/utils/stats/search';

/** 本地问答会话挂在唯一一个「账号」下：它不需要登录，也不能被账号探测覆盖 */
export const LOCAL_ACCOUNT_ID = 'local:self';
const LOCAL_ACCOUNT_NAME = '本地问答';

export interface ArchiveAskInput {
  /** 当次 ai.ask 的 jobId */
  jobId: string;
  query: string;
  answer: string;
  citations: AskRecord['citations'];
  intentVerdict: IntentVerdict;
  model: string;
  tokensIn: number;
  tokensOut: number;
  costEst: number;
  retrieved: number;
  retrieveSource: AskRecord['retrieveSource'];
}

export interface ArchiveAskResult {
  askId: string;
  convId: string;
}

/** 标题：压平换行、去掉多余空白，按字符截断（不切开 emoji） */
function titleOf(query: string, max = 40): string {
  const flat = query.replace(/\s+/g, ' ').trim();
  if (!flat) return '未命名提问';
  const chars = [...flat];
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : flat;
}

/** 回答正文里附上引用：导出成 md 之后，读到的人也知道这段话的依据 */
function answerWithCitations(answer: string, citations: AskRecord['citations']): string {
  const body = answer.trim() || '（模型没有返回内容）';
  if (!citations.length) return body;
  const lines = citations.map((c) => `- 《${c.title}》（${c.site}）`);
  return `${body}\n\n---\n\n**参考来源**\n\n${lines.join('\n')}`;
}

export async function archiveAsk(input: ArchiveAskInput): Promise<ArchiveAskResult> {
  const now = isoNow();
  const askId = input.jobId || uuid();
  const convId = `local:${askId}`;
  const title = titleOf(input.query);
  const answer = answerWithCitations(input.answer, input.citations);

  // 哈希要在事务外算：Web Crypto 的 await 会让 IDB 事务提前提交。
  const contentHash = await sha256Hex(`${title}\n${input.query}\n${answer}`);

  const messages: Message[] = [
    {
      id: `${convId}:0`,
      convId,
      order: 0,
      role: 'user',
      content: input.query,
      createdAt: now,
      charCount: input.query.length,
    },
    {
      id: `${convId}:1`,
      convId,
      order: 1,
      role: 'assistant',
      content: answer,
      createdAt: now,
      charCount: answer.length,
    },
  ];

  const charCount = messages.reduce((n, m) => n + m.charCount, 0);

  const conv: Conversation = {
    id: convId,
    site: LOCAL_SITE,
    accountId: LOCAL_ACCOUNT_ID,
    remoteId: askId,
    title,
    url: '',
    ...(input.model ? { model: input.model } : {}),
    createdAt: now,
    lastMessageAt: now,
    messageCount: messages.length,
    charCount,
    contentHash,
    sourceDeleted: false,
    partial: false,
    adapterVersion: 0,
    capturedAt: now,
    updatedAt: now,
  };

  const record: AskRecord = {
    id: askId,
    query: input.query,
    answer: input.answer,
    citations: input.citations,
    intentVerdict: input.intentVerdict,
    model: input.model,
    tokensIn: input.tokensIn,
    tokensOut: input.tokensOut,
    costEst: input.costEst,
    retrieved: input.retrieved,
    retrieveSource: input.retrieveSource,
    convId,
    createdAt: now,
  };

  const date = now.slice(0, 10);
  const terms = buildTerms({
    convId,
    title,
    firstQuery: input.query,
    contents: messages.map((m) => m.content),
  });

  await withTx(
    ['askLog', 'accounts', 'conversations', 'messages', 'dailyStats', 'searchTerms'],
    'readwrite',
    async (ctx) => {
      // 本地账号只建一次；已存在就保留首次探测时间，只刷 lastSeenAt
      const accStore = ctx.store('accounts');
      const prevAcc = await reqAsPromise<Account | undefined>(accStore.get(LOCAL_ACCOUNT_ID));
      accStore.put({
        id: LOCAL_ACCOUNT_ID,
        site: LOCAL_SITE,
        displayName: LOCAL_ACCOUNT_NAME,
        isLoggedIn: true,
        detectedAt: prevAcc?.detectedAt ?? now,
        lastSeenAt: now,
      });

      // 重复归档同一条时不能重复累加统计：先读旧会话，再覆盖
      const oldConv = await reqAsPromise<Conversation | undefined>(
        ctx.store('conversations').get(convId),
      );
      ctx.store('conversations').put(conv);

      // messages 整体覆盖（同一 job 重复归档时不留残留）
      const msgStore = ctx.store('messages');
      const oldMsgKeys = await reqAsPromise<IDBValidKey[]>(
        msgStore.index('byConv').getAllKeys(IDBKeyRange.only(convId)),
      );
      for (const k of oldMsgKeys) msgStore.delete(k);
      for (const m of messages) msgStore.put(m);

      // 日统计：问答也计入总量，但 site 是 local，平台维度图表会单独排除
      const statStore = ctx.store('dailyStats');
      const prevStat =
        (await reqAsPromise<
          { date: string; site: SiteKey; convCount: number; msgCount: number; charCount: number } | undefined
        >(statStore.get([date, LOCAL_SITE]))) ?? {
          date,
          site: LOCAL_SITE,
          convCount: 0,
          msgCount: 0,
          charCount: 0,
        };
      // 重复归档同一条时不能重复累加：用旧会话的条数做差
      const dConv = oldConv ? 0 : 1;
      const dMsg = messages.length - (oldConv?.messageCount ?? 0);
      const dChar = charCount - (oldConv?.charCount ?? 0);
      statStore.put({
        date,
        site: LOCAL_SITE,
        convCount: Math.max(0, prevStat.convCount + dConv),
        msgCount: Math.max(0, prevStat.msgCount + dMsg),
        charCount: Math.max(0, prevStat.charCount + dChar),
      });

      // 倒排索引：问答内容也要能被下一次提问召回
      const termStore = ctx.store('searchTerms');
      const oldTermKeys = await reqAsPromise<IDBValidKey[]>(
        termStore.index('byConv').getAllKeys(IDBKeyRange.only(convId)),
      );
      for (const k of oldTermKeys) termStore.delete(k);
      for (const t of terms) termStore.put({ term: t.term, convId, weight: t.weight });

      ctx.store('askLog').put(record);
    },
  );

  return { askId, convId };
}
