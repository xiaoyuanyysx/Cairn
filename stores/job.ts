import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import type { CaptureJobState, ExportBatchResult } from '@/utils/shared/api-types';
import type { AiJob, SiteKey } from '@/utils/shared/types';
import { connectJobPort, type JobPort } from '@/utils/messaging/ports';
import { rpc } from '@/utils/messaging/client';

export const useJobStore = defineStore('job', () => {
  /** 最近一次采集任务（跑完了也要留着：失败列表、「重试失败」都靠它） */
  const latest = ref<CaptureJobState | null>(null);
  /** 正在跑的任务（多任务并行后不再只有一个） */
  const captures = ref<CaptureJobState[]>([]);
  /**
   * 默认展示哪一个：有运行中的就取第一个，否则退回最近一次。
   * 只关心「有没有任务在跑」的地方继续用它，不用改。
   */
  const capture = computed<CaptureJobState | null>(() => captures.value[0] ?? latest.value);  const progress = ref({ done: 0, total: 0, currentSite: '', currentTitle: '', failed: 0 });
  const ai = ref<AiJob | null>(null);
  const aiProgress = ref({ done: 0, total: 0, tokensIn: 0, tokensOut: 0, costEst: 0 });
  const lastExport = ref<ExportBatchResult | null>(null);
  const ports: JobPort[] = [];

  type ProgressPayload = {
    jobId?: string;
    done: number;
    total: number;
    currentSite: string;
    currentTitle: string;
    failed: number;
  };

  /** 还在跑的任务才算「运行中」：已结束的任务留在列表里会变成永不消失的「抓取中」 */
  function isLive(j: CaptureJobState): boolean {
    return j.status === 'running' || j.status === 'queued';
  }

  /** 进度事件按 jobId 落到对应任务上：多任务时不能都算到「当前那一个」头上 */
  function applyProgress(p: ProgressPayload): void {
    progress.value = p;
    const idx = p.jobId ? captures.value.findIndex((j) => j.jobId === p.jobId) : -1;
    if (idx < 0) return;
    const cur = captures.value[idx]!;
    captures.value[idx] = {
      ...cur,
      done: p.done,
      total: p.total,
      ...(p.currentSite ? { currentSite: p.currentSite as SiteKey } : {}),
      currentConvTitle: p.currentTitle,
    };
  }

  function attach(): void {
    if (ports.length) return;

    const cap = connectJobPort('capture', {
      jobId: '',
      onEvent: (name, payload) => {
        if (name === 'evt.capture.progress') applyProgress(payload as ProgressPayload);
        if (name === 'evt.capture.done') {
          void refreshCapture();
          // 收尾（落盘索引 / 关窗口）比 done 事件晚几百毫秒到几秒，
          // 那期间后台还挂着这个任务；补一次刷新，别让「已完成」停在列表里
          setTimeout(() => void refreshCapture(), 2_000);
        }
      },
      onReconnect: () => void refreshCapture(),
    });
    ports.push(cap);

    const aiPort = connectJobPort('ai', {
      onEvent: (name, payload) => {
        if (name === 'evt.ai.progress') {
          aiProgress.value = payload as typeof aiProgress.value;
        }
        if (name === 'evt.ai.done' || name === 'evt.ai.error') void refreshAi();
      },
      onReconnect: () => void refreshAi(),
    });
    ports.push(aiPort);

    const exp = connectJobPort('export', {
      onEvent: (name, payload) => {
        if (name === 'evt.export.done') lastExport.value = payload as ExportBatchResult;
      },
    });
    ports.push(exp);
  }

  function detach(): void {
    for (const p of ports) p.close();
    ports.length = 0;
    stopPoll();
  }

  /**
   * 任务在跑的时候轻量轮询一次状态。
   *
   * 只靠 Port 事件是不够的：SW 被回收/重启时既不会有 done，也不会有 error，
   * 界面就停在最后一次进度上转圈 —— 用户看到的是「卡住 / 断开」。
   * 轮询能把「其实已经 paused（可继续）」如实显示出来。
   */
  let pollTimer: ReturnType<typeof setInterval> | null = null;

  function stopPoll(): void {
    if (!pollTimer) return;
    clearInterval(pollTimer);
    pollTimer = null;
  }

  function ensurePoll(): void {
    if (pollTimer) return;
    pollTimer = setInterval(() => void refreshCapture(), 4_000);
  }

  async function refreshCapture(): Promise<void> {
    try {
      const [running, last] = await Promise.all([
        rpc('capture.job.active').catch(() => [] as CaptureJobState[]),
        rpc('capture.job.status', {}).catch(() => null),
      ]);
      // 后台可能把「刚写完终态、还没摘运行表」的任务也返回过来：这里再滤一遍，
      // 界面只认 running/queued，别让已完成的任务挂在「批量抓取中」
      captures.value = (running ?? []).filter(isLive);
      latest.value = last;
    } catch {
      // 后台暂时不可达（SW 正在重启）：保留上一次状态，别把界面清成「没有任务」
      return;
    }
    // 只要列表里还有任务就继续轮询：收尾阶段结束后它们会自己消失
    if (captures.value.length) ensurePoll();
    else stopPoll();
  }

  async function refreshAi(): Promise<void> {
    ai.value = await rpc('ai.job.status', {}).catch(() => null);
  }

  return { capture, latest, captures, progress, ai, aiProgress, lastExport, attach, detach, refreshCapture, refreshAi };
});
