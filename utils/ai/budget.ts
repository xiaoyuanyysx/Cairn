/**
 * L1 · AI 预算（日 / 月），批次边界检查
 * 记账落在 derivedCache，避免为预算再开一张表。
 */
import { KeeperError } from '@/utils/shared/errors';
import { round4, todayStr, ymd } from '@/utils/shared/util';
import { get as cacheGet, put as cachePut } from '@/utils/db/repos/derivedCache';

const SPEND_KEY = 'ai:spend';

export interface SpendState {
  date: string;
  dayCost: number;
  month: string;
  monthCost: number;
}

function emptyState(): SpendState {
  const now = new Date();
  return { date: todayStr(), dayCost: 0, month: ymd(new Date(now.getFullYear(), now.getMonth(), 1)), monthCost: 0 };
}

export class BudgetGuard {
  constructor(private readonly limits: { daily?: number; monthly?: number }) {}

  private async read(): Promise<SpendState> {
    const hit = await cacheGet<SpendState>(SPEND_KEY);
    const state = hit?.value ?? emptyState();
    const today = todayStr();
    const month = ymd(new Date(new Date().getFullYear(), new Date().getMonth(), 1));
    return {
      date: state.date === today ? state.date : today,
      dayCost: state.date === today ? state.dayCost : 0,
      month: state.month === month ? state.month : month,
      monthCost: state.month === month ? state.monthCost : 0,
    };
  }

  /** 发起请求前检查；超限抛 E_AI_BUDGET_EXCEEDED 且不发请求 */
  async check(): Promise<void> {
    const { daily, monthly } = this.limits;
    if (!daily && !monthly) return;
    const state = await this.read();
    if (daily && state.dayCost >= daily) {
      throw new KeeperError('E_AI_BUDGET_EXCEEDED', '已达 AI 日预算上限');
    }
    if (monthly && state.monthCost >= monthly) {
      throw new KeeperError('E_AI_BUDGET_EXCEEDED', '已达 AI 月预算上限');
    }
  }

  async add(cost: number): Promise<void> {
    if (!cost) return;
    const state = await this.read();
    const next: SpendState = {
      ...state,
      dayCost: round4(state.dayCost + cost),
      monthCost: round4(state.monthCost + cost),
    };
    await cachePut(SPEND_KEY, 'budget', next, 1);
  }

  async snapshot(): Promise<SpendState> {
    return this.read();
  }
}
