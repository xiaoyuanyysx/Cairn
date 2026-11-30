/**
 * L3 · 采集风控（PRD FR-C2 / ARCHITECTURE §6.4）
 *
 * 以前这里还有一个「单站每日上限」：一天最多采 500 条，超了就抛
 * `E_DAILY_LIMIT_REACHED` 把任务暂停到第二天。全量采集本来就要几个小时，
 * 跑到一半被这条拦住、只能明天接着来，实际体验就是「永远导不完」。
 * 上限已经取消：限流只保留「会话间隔 + 风控检测」，条数不再设限。
 */
import { KeeperError } from '@/utils/shared/errors';

/** CS 侧检测到验证码/异常页时抛出，任务转 paused */
export const RISK_CONTROL_HINT = '站点触发风控，已暂停。建议手动分批采集或稍后再试。';

export function isRiskControlError(e: unknown): boolean {
  return e instanceof KeeperError && e.code === 'E_RISK_CONTROL';
}
