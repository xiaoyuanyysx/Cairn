/**
 * L1 · AI HTTP 公共层：超时、错误分类、重试策略（INTERFACES §7.5）
 */
import { KeeperError } from '@/utils/shared/errors';
import { sleep } from '@/utils/shared/util';

export interface HttpResult {
  status: number;
  json: unknown;
  latencyMs: number;
  raw: string;
}

export interface PostOptions {
  headers: Record<string, string>;
  body: unknown;
  timeoutMs: number;
  signal?: AbortSignal;
}

/** 单次请求，不做重试；错误一律映射成 KeeperError */
export async function postJson(url: string, opts: PostOptions): Promise<HttpResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  const onAbort = () => controller.abort();
  opts.signal?.addEventListener('abort', onAbort);
  const started = Date.now();

  try {
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...opts.headers },
        body: JSON.stringify(opts.body),
        signal: controller.signal,
      });
    } catch (e) {
      if (controller.signal.aborted && !opts.signal?.aborted) {
        throw new KeeperError('E_AI_TIMEOUT', 'AI 请求超时');
      }
      if (opts.signal?.aborted) throw new KeeperError('E_CANCELLED', '请求已取消');
      throw new KeeperError('E_AI_UNAVAILABLE', '网络连接失败', e);
    }

    const raw = await res.text();
    let json: unknown = null;
    try {
      json = raw ? JSON.parse(raw) : null;
    } catch {
      json = null;
    }

    if (!res.ok) {
      throw mapStatus(res.status, raw);
    }
    return { status: res.status, json, latencyMs: Date.now() - started, raw };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
  }
}

export function mapStatus(status: number, body: string): KeeperError {
  const detail = body.slice(0, 300);
  if (status === 401 || status === 403) return new KeeperError('E_AI_AUTH', 'AI 服务鉴权失败，请检查 Key', detail);
  if (status === 429) return new KeeperError('E_AI_RATE_LIMIT', 'AI 服务限流', detail);
  if (status === 400 && /content|safety|policy/i.test(body)) {
    return new KeeperError('E_AI_CONTENT_FILTER', 'AI 拒绝了该内容', detail);
  }
  if (status >= 500) return new KeeperError('E_AI_UNAVAILABLE', `AI 服务错误（${status}）`, detail);
  return new KeeperError('E_AI_UNAVAILABLE', `AI 请求失败（${status}）`, detail);
}

/**
 * 按错误类型重试：网络失败 2 次（800/2400ms）、429 最多 2 次、5xx 1 次。
 * 401/403、超时、内容过滤不重试。
 */
export async function withRetry<T>(
  fn: (attempt: number) => Promise<T>,
  opts: { signal?: AbortSignal; retryAfter?: () => number } = {},
): Promise<T> {
  let networkRetries = 0;
  let rateRetries = 0;
  let serverRetries = 0;

  for (;;) {
    try {
      return await fn(networkRetries + rateRetries + serverRetries);
    } catch (e) {
      const err = e instanceof KeeperError ? e : new KeeperError('E_AI_UNAVAILABLE', 'AI 调用失败', e);
      if (opts.signal?.aborted) throw new KeeperError('E_CANCELLED', '请求已取消');

      if (err.code === 'E_AI_UNAVAILABLE' && networkRetries < 2) {
        await sleep(networkRetries === 0 ? 800 : 2400);
        networkRetries++;
        continue;
      }
      if (err.code === 'E_AI_RATE_LIMIT' && rateRetries < 2) {
        await sleep(opts.retryAfter?.() ?? 3_000);
        rateRetries++;
        continue;
      }
      if (err.code === 'E_AI_UNAVAILABLE' && serverRetries < 1) {
        await sleep(1_500);
        serverRetries++;
        continue;
      }
      throw err;
    }
  }
}
