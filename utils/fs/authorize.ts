/**
 * 目录写权限：一次授权，之后复用。
 *
 * 为什么需要这一层：
 * FSA（File System Access）的权限由浏览器保管，重启浏览器 / 扩展更新后会退回 `prompt`。
 * `requestPermission()` 必须发生在用户手势里，而真正写文件的是后台 Service Worker
 * （没有手势），于是每次采集都表现为「目录权限失效，请重新授权」——用户看到的就是
 * 「每次都让我授权」。
 *
 * 这里的做法：扩展页面（看板 / 设置 / 侧边栏）一打开就先探一次权限，
 * - 已 granted / 未绑定 / 被明确拒绝 → 直接结束，不做任何打扰；
 * - 还是 prompt → 挂一个手势监听，用户第一次点击或按键时顺手补授权。
 * 采集按钮的点击本身也是手势，所以点击时会再确保一次（并发调用会被去重）。
 * 结果：每个浏览器会话最多弹一次授权框，之后同会话内一直可用。
 */
import { rpc } from '@/utils/messaging/client';
import { getDirHandle } from '@/utils/db/repos/exportState';
import { handlePermission, requestHandlePermission } from './handleStore';

export type DirPermissionState = 'granted' | 'prompt' | 'denied' | 'unbound';

/** 同一时刻只允许一个授权流程，避免按钮点击与手势监听同时弹两次框 */
let inFlight: Promise<DirPermissionState> | null = null;

async function probe(allowRequest: boolean): Promise<DirPermissionState> {
  let handleKey = '';
  let channel = '';
  try {
    const s = await rpc('settings.get');
    handleKey = s.directory.handleKey;
    channel = s.directory.channel;
  } catch {
    return 'prompt';
  }
  if (channel !== 'fsa' || !handleKey) return 'unbound';

  const rec = await getDirHandle(handleKey).catch(() => null);
  const handle = rec?.handle as FileSystemDirectoryHandle | undefined;
  if (!handle) return 'unbound';

  const cur = await handlePermission(handle);
  if (cur === 'granted' || cur === 'denied' || !allowRequest) return cur;
  return requestHandlePermission(handle);
}

/**
 * 确保「指定目录」可写。返回值用于决定提示文案。
 * 必须在用户手势内调用，否则浏览器只会返回 prompt（不会弹框）。
 */
export function ensureDirectoryPermission(): Promise<DirPermissionState> {
  if (!inFlight) {
    inFlight = probe(true).finally(() => {
      inFlight = null;
    });
  }
  return inFlight;
}

export interface AutoAuthorizeOptions {
  /** 权限状态变化（用于界面上提示「待授权」） */
  onState?: (state: DirPermissionState) => void;
  /** 最多在用户手势里补几次授权（默认 2 次，避免用户一直关框被反复骚扰） */
  maxAttempts?: number;
}

/**
 * 页面级自动授权：装载后先探一次，未授权则等用户第一次手势。
 * 返回卸载函数。
 */
export function installAutoAuthorize(opts: AutoAuthorizeOptions = {}): () => void {
  const maxAttempts = opts.maxAttempts ?? 2;
  let settled = false;
  let disposed = false;
  let attempts = 0;

  const stopGesture = () => {
    window.removeEventListener('pointerdown', onGesture, true);
    window.removeEventListener('keydown', onGesture, true);
  };

  const report = (state: DirPermissionState) => {
    if (disposed) return;
    opts.onState?.(state);
    if (state !== 'prompt') {
      settled = true;
      stopGesture();
    }
  };

  function onGesture(): void {
    if (disposed || settled || attempts >= maxAttempts) return;
    attempts += 1;
    void ensureDirectoryPermission().then(report);
  }

  // 无手势探测：已授权 / 未绑定 / 被拒绝都到此为止，不打扰用户
  void probe(false).then(report);

  window.addEventListener('pointerdown', onGesture, { capture: true });
  window.addEventListener('keydown', onGesture, { capture: true });

  return () => {
    disposed = true;
    stopGesture();
  };
}
