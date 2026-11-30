/**
 * L1 · 路径安全与原子写帮助器
 */
import { KeeperError } from '@/utils/shared/errors';

/** relPath 一律 `/` 分隔，禁止 `..`、绝对路径、盘符 */
export function assertSafeRelPath(relPath: string): string {
  const p = relPath.replace(/\\/g, '/').trim();
  if (!p) throw new KeeperError('E_INVALID_ARG', '文件路径为空');
  if (p.startsWith('/')) throw new KeeperError('E_INVALID_ARG', '不允许绝对路径');
  if (/^[a-zA-Z]:/.test(p)) throw new KeeperError('E_INVALID_ARG', '不允许盘符路径');
  const parts = p.split('/');
  if (parts.some((seg) => seg === '..' || seg === '.' || seg === '')) {
    throw new KeeperError('E_INVALID_ARG', '非法路径片段');
  }
  return parts.join('/');
}

export function splitPath(relPath: string): { dirs: string[]; file: string } {
  const safe = assertSafeRelPath(relPath);
  const parts = safe.split('/');
  const file = parts.pop()!;
  return { dirs: parts, file };
}

export function joinPath(...parts: string[]): string {
  return parts
    .map((p) => p.replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .join('/');
}

/** UTF-8 → base64（SW 里没有 btoa 时的兜底） */
export function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  if (typeof btoa === 'function') return btoa(binary);
  throw new KeeperError('E_UNSUPPORTED_BROWSER', '当前环境不支持 base64 编码');
}

/** 把 IO 异常映射成领域错误码（E_QUOTA_EXCEEDED / E_IO_FAILED） */
export function mapIoError(e: unknown): KeeperError {
  if (e instanceof KeeperError) return e;
  const err = e as { name?: string; message?: string };
  if (err?.name === 'QuotaExceededError' || /quota/i.test(err?.message ?? '')) {
    return new KeeperError('E_QUOTA_EXCEEDED', '磁盘空间不足，数据已保留在本地库', e);
  }
  if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') {
    return new KeeperError('E_PERMISSION_DENIED', '目录权限已失效，请重新授权', e);
  }
  return new KeeperError('E_IO_FAILED', (err?.message ?? '写入文件失败').slice(0, 60), e);
}
