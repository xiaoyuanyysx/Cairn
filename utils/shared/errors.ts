/**
 * L0 · 错误模型
 * 错误码与用户文案的映射集中在此（INTERFACES §1.4）；UI 只消费 code。
 */
import type { ApiError, ErrorCode } from './types';

interface ErrorMeta {
  message: string;
  retryable: boolean;
}

export const ERROR_META: Record<ErrorCode, ErrorMeta> = {
  E_INVALID_ARG: { message: '参数不合法', retryable: false },
  E_NOT_FOUND: { message: '未找到对应数据', retryable: false },
  E_BUSY: { message: '有任务正在运行，请稍后再试', retryable: true },
  E_CANCELLED: { message: '操作已取消', retryable: false },
  E_READONLY_CONTEXT: { message: '当前页面只能读取数据', retryable: false },
  E_METHOD_NOT_FOUND: { message: '当前版本不支持该操作', retryable: false },
  E_INTERNAL: { message: '内部错误，请查看诊断信息', retryable: true },

  E_NO_ACTIVE_TAB: { message: '没有找到可用的标签页', retryable: false },
  E_UNSUPPORTED_SITE: { message: '当前页面不是支持的 AI 平台', retryable: false },
  E_ADAPTER_MISSING: { message: '适配器未就绪，请刷新页面后重试', retryable: true },
  E_NOT_LOGGED_IN: { message: '请先登录该站点', retryable: false },
  E_NETWORK_UNREACHABLE: { message: '网络不可达，请检查网络', retryable: true },
  E_PARSE_EMPTY: { message: '未解析到消息，站点可能已改版', retryable: true },
  E_CONV_MISMATCH: { message: '未能打开目标会话，已跳过（可能停在新建对话页）', retryable: true },
  E_CONV_TIMEOUT: { message: '这条会话采集超时，已跳过', retryable: true },
  E_READINESS_TIMEOUT: { message: '已采集当前快照，可能不完整', retryable: true },
  E_SITE_DISABLED: { message: '该站点已停用', retryable: false },
  E_RISK_CONTROL: { message: '站点触发风控，建议手动分批', retryable: false },

  E_PERMISSION_DENIED: { message: '目录权限已失效，请重新授权', retryable: false },
  E_QUOTA_EXCEEDED: { message: '磁盘空间不足，数据已保留在本地库', retryable: false },
  E_IO_FAILED: { message: '写入文件失败', retryable: true },
  E_UNSUPPORTED_BROWSER: { message: '当前浏览器不支持该能力', retryable: false },
  E_DIR_NOT_BOUND: { message: '尚未选择保存目录', retryable: false },

  E_DB_FAILED: { message: '本地数据库操作失败', retryable: true },
  E_SCHEMA_MIGRATION_FAILED: { message: '数据库升级失败，请先导出备份', retryable: false },
  E_DUPLICATE_KEY: { message: '数据已存在', retryable: false },

  E_AI_NOT_CONFIGURED: { message: '尚未配置 AI 服务', retryable: false },
  E_AI_AUTH: { message: 'AI 服务鉴权失败，请检查 Key', retryable: false },
  E_AI_RATE_LIMIT: { message: 'AI 服务限流，已自动重试', retryable: true },
  E_AI_UNAVAILABLE: { message: 'AI 服务暂不可用', retryable: true },
  E_AI_TIMEOUT: { message: 'AI 请求超时', retryable: true },
  E_AI_BAD_JSON: { message: 'AI 返回内容无法解析', retryable: true },
  E_AI_BUDGET_EXCEEDED: { message: '已达 AI 预算上限', retryable: false },
  E_AI_CONTENT_FILTER: { message: 'AI 拒绝了该内容', retryable: false },

  E_INTENT_BLOCKED: { message: '这句话更像通用提问', retryable: false },
};

export class KeeperError extends Error implements ApiError {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  readonly detail?: unknown;

  constructor(code: ErrorCode, message?: string, detail?: unknown) {
    super(message ?? ERROR_META[code].message);
    this.name = 'KeeperError';
    this.code = code;
    this.retryable = ERROR_META[code].retryable;
    if (detail !== undefined) this.detail = detail;
  }

  toApiError(): ApiError {
    return {
      code: this.code,
      message: this.message.slice(0, 60),
      retryable: this.retryable,
      ...(this.detail !== undefined ? { detail: this.detail } : {}),
    };
  }
}

export function fail(code: ErrorCode, message?: string, detail?: unknown): never {
  throw new KeeperError(code, message, detail);
}

export function isKeeperError(e: unknown): e is KeeperError {
  return e instanceof KeeperError;
}

export function isApiError(e: unknown): e is ApiError {
  return (
    typeof e === 'object' &&
    e !== null &&
    typeof (e as ApiError).code === 'string' &&
    typeof (e as ApiError).retryable === 'boolean'
  );
}

/** 任意异常 → ApiError，保证 message ≤60 字 */
export function toApiError(e: unknown): ApiError {
  if (isKeeperError(e)) return e.toApiError();
  if (isApiError(e)) return { ...e, message: String(e.message ?? '').slice(0, 60) };
  const message = e instanceof Error ? e.message : String(e);
  return {
    code: 'E_INTERNAL',
    message: (message || ERROR_META.E_INTERNAL.message).slice(0, 60),
    retryable: true,
    ...(e instanceof Error && e.stack ? { detail: e.stack } : {}),
  };
}

export function errorText(code: ErrorCode): string {
  return ERROR_META[code]?.message ?? '未知错误';
}

/**
 * 用户在系统选择器里点了「取消」——这不是错误，不该弹红条。
 * showDirectoryPicker / showOpenFilePicker 取消时抛 DOMException(AbortError)。
 */
export function isUserCancel(e: unknown): boolean {
  const name = (e as { name?: string } | null)?.name;
  if (name === 'AbortError') return true;
  const msg = e instanceof Error ? e.message : String(e);
  return /aborted|The user aborted a request/i.test(msg);
}

/**
 * 面向用户的错误文案：具体原因优先，没有具体原因才退回通用文案。
 *
 * UI 里只传 code 会让所有 E_INVALID_ARG 都显示成「参数不合法」，
 * 把「该操作必须在看板或设置页中发起」这类真正能定位问题的信息吞掉。
 */
export function describeError(e: unknown): string {
  const err = toApiError(e);
  const generic = ERROR_META[err.code]?.message ?? '未知错误';
  if (err.code === 'E_INTERNAL') return generic;
  const msg = (err.message ?? '').trim();
  return msg && msg !== generic ? msg : generic;
}
