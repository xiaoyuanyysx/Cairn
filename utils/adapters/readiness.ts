/**
 * L2 · 通用「等流式结束」实现（可被适配器覆写）
 *
 * 三条件：停止生成按钮消失 → 消息节点数 500ms 内不变 → 无 aria-busy 容器。
 * 超时返回 { ready:false, partial:true }，采集继续（PRD 10）。
 */
import { LIMITS } from '@/utils/shared/constants';
import type { AdapterContext, ReadinessOptions, ReadinessResult } from './types';
import { isStreaming } from './dom';

export interface StabilityProbe {
  /** 当前消息节点数 */
  count: () => number;
  /** 是否有流式指示；默认使用通用 isStreaming */
  streaming?: (doc: Document) => boolean;
}

export async function waitForStable(
  ctx: AdapterContext,
  probe: StabilityProbe,
  opts: ReadinessOptions = {},
): Promise<ReadinessResult> {
  const stableMs = opts.stableMs ?? LIMITS.STABLE_MS;
  const timeoutMs = opts.timeoutMs ?? LIMITS.READINESS_TIMEOUT_MS;
  const started = Date.now();
  const streamingCheck = probe.streaming ?? isStreaming;

  let lastCount = -1;
  let lastChangeAt = Date.now();

  while (Date.now() - started < timeoutMs) {
    if (ctx.signal.aborted) {
      return { ready: false, partial: true, elapsedMs: Date.now() - started, reason: 'aborted' };
    }

    let count = 0;
    try {
      count = probe.count();
    } catch {
      count = 0;
    }

    if (count !== lastCount) {
      lastCount = count;
      lastChangeAt = Date.now();
    }

    const streaming = streamingCheck(ctx.doc);
    if (streaming || count === 0) {
      // 流式中或还没渲染出消息：重置稳定计时
      lastChangeAt = Date.now();
    } else if (Date.now() - lastChangeAt >= stableMs) {
      return { ready: true, partial: false, elapsedMs: Date.now() - started, reason: 'stable' };
    }

    await ctx.sleep(120);
  }

  return { ready: false, partial: true, elapsedMs: Date.now() - started, reason: 'timeout' };
}
