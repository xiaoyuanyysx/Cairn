/**
 * L3 · 检查点（captureJobs 只在 BG 写）
 */
import type { CaptureJob } from '@/utils/shared/types';
import { isoNow } from '@/utils/shared/util';
import * as repo from '@/utils/db/repos/captureJobs';

export async function createCheckpoint(job: Omit<CaptureJob, 'startedAt' | 'updatedAt'>): Promise<CaptureJob> {
  const now = isoNow();
  const full: CaptureJob = { ...job, startedAt: now, updatedAt: now };
  await repo.put(full);
  return full;
}

export async function saveCheckpoint(
  jobId: string,
  patch: Partial<CaptureJob>,
): Promise<CaptureJob | null> {
  return repo.patch(jobId, { ...patch, updatedAt: isoNow() });
}

export interface RecoverySummary {
  /** 所有仍未结束（paused）的任务 */
  jobs: CaptureJob[];
  /** 本次启动时还标着 running 的任务：只有这些才算「被中断」 */
  interrupted: CaptureJob[];
}

/** BG 启动：running → paused，并提示可继续（SW 被回收后的恢复） */
export async function recoverInterrupted(): Promise<RecoverySummary> {
  const pending = await repo.findInterrupted();
  const jobs: CaptureJob[] = [];
  const interrupted: CaptureJob[] = [];
  for (const job of pending) {
    if (job.status !== 'running') {
      // 用户自己暂停的任务：不进提示，避免每次开机都弹「被中断」
      jobs.push(job);
      continue;
    }
    const next = await repo.patch(job.jobId, {
      status: 'paused',
      message: '任务已中断，可继续',
      updatedAt: isoNow(),
    });
    if (next) {
      jobs.push(next);
      interrupted.push(next);
    }
  }
  return { jobs, interrupted };
}
