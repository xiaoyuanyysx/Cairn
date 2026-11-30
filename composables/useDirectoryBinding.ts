/**
 * 保存位置绑定：看板设置与侧边栏共用同一套逻辑。
 *
 * 原先 onboarding 里另写了一份，两处实现分叉——引导页还因为「必须在扩展页面发起」
 * 的守卫被拒，用户完全无法完成任务。现在只保留这一份，且只从扩展页面调用。
 */
import { computed, ref } from 'vue';
import { rpc } from '@/utils/messaging/client';
import { canPickDirectory, pickDirectory } from '@/utils/fs';
import {
  handlePermission,
  persistPickedHandle,
} from '@/utils/fs/handleStore';
import { ensureDirectoryPermission } from '@/utils/fs/authorize';
import { getDirHandle } from '@/utils/db/repos/exportState';
import { describeError, isUserCancel } from '@/utils/shared/errors';
import type { DirStatus } from '@/utils/shared/api-types';

export type NoticeKind = 'ok' | 'error';
export type BusyKind = '' | 'fsa' | 'downloads' | 'auth';

export function useDirectoryBinding() {
  const status = ref<DirStatus | null>(null);
  const busy = ref<BusyKind>('');
  const subdir = ref('AI对话数据');
  const notice = ref<{ text: string; kind: NoticeKind } | null>(null);

  /** 浏览器是否支持「指定目录」（Firefox 不支持，只能下载） */
  const canFsa = canPickDirectory();
  const bound = computed(() => Boolean(status.value?.bound));

  const pathText = computed(() => {
    if (!status.value) return '正在检测…';
    if (!status.value.bound) return '未设置（采集只入库，不写文件）';
    const kind = status.value.channel === 'fsa' ? '指定目录' : '下载目录';
    return `${status.value.displayPath || '（未命名）'}（${kind}）`;
  });

  const badgeText = computed(() => {
    if (!status.value) return '检测中';
    if (!status.value.bound) return '未绑定';
    return status.value.permission === 'granted' ? '可写入' : '待授权';
  });

  const badgeClass = computed(() => {
    if (!status.value) return '';
    if (!status.value.bound) return 'warn';
    return status.value.permission === 'granted' ? 'ok' : 'warn';
  });

  const hint = computed(() =>
    canFsa
      ? '授权只需一次，之后采集不再询问；浏览器重启后第一次操作会自动补一次授权。'
      : '当前浏览器不支持指定目录，文件会写入下载目录。',
  );

  /** 已绑定但还没拿到写权限：界面上要显眼地提示并给出一个按钮 */
  const needsAuth = computed(
    () => Boolean(status.value?.bound) && status.value?.channel === 'fsa' && status.value?.permission !== 'granted',
  );

  let noticeTimer: ReturnType<typeof setTimeout> | null = null;

  /** 报错多留一会儿，否则用户还没看清就消失了 */
  function say(text: string, kind: NoticeKind = 'ok') {
    if (noticeTimer) clearTimeout(noticeTimer);
    notice.value = { text, kind };
    noticeTimer = setTimeout(
      () => {
        notice.value = null;
        noticeTimer = null;
      },
      kind === 'error' ? 6000 : 3000,
    );
  }

  async function refresh(): Promise<void> {
    try {
      const [st, s] = await Promise.all([rpc('export.dir.status'), rpc('settings.get')]);
      status.value = st;
      if (s.directory.subdir) subdir.value = s.directory.subdir;
      // 后台 SW 与页面各有一套权限视图，偶尔会不同步。
      // 只要页面这边能看到 granted，就按可写显示 —— 否则会一直挂着「待授权」，
      // 用户就会反复去点授权，正是「每次都要授权」的观感来源。
      if (st.bound && st.channel === 'fsa' && st.permission !== 'granted' && s.directory.handleKey) {
        const rec = await getDirHandle(s.directory.handleKey).catch(() => null);
        const h = rec?.handle as FileSystemDirectoryHandle | undefined;
        if (h) {
          const local = await handlePermission(h);
          if (local === 'granted') status.value = { ...st, permission: 'granted' };
        }
      }
    } catch {
      status.value = null;
    }
  }

  /** 保存后立刻争取一次读权限，省得用户点采集时才被要求授权 */
  async function chooseDir(): Promise<boolean> {
    if (!canFsa) {
      say('当前浏览器不支持指定目录，请用下载目录', 'error');
      return false;
    }
    busy.value = 'fsa';
    try {
      const handle = await pickDirectory();
      const ref2 = await persistPickedHandle(handle);
      const granted = await handlePermission(handle);
      await rpc('export.dir.bind', {
        handleKey: ref2.handleKey,
        displayPath: ref2.displayPath,
        channel: 'fsa',
      });
      await refresh();
      say(
        granted === 'granted'
          ? `已绑定「${ref2.displayPath}」，之后无需重复授权`
          : '已绑定，首次写入时会请求一次授权',
      );
      return true;
    } catch (e) {
      if (isUserCancel(e)) return false; // 用户在选择器里点了取消，不算失败
      console.error('[aick/dir]', e);
      say(describeError(e), 'error');
      return false;
    } finally {
      busy.value = '';
    }
  }

  async function useDownloads(): Promise<boolean> {
    const name = subdir.value.trim();
    if (!name) {
      say('请先填下载子目录名', 'error');
      return false;
    }
    busy.value = 'downloads';
    try {
      await rpc('export.dir.bind', {
        handleKey: '',
        displayPath: `下载/${name}`,
        channel: 'downloads',
        subdir: name,
      });
      await refresh();
      say('已切换到下载目录');
      return true;
    } catch (e) {
      console.error('[aick/dir]', e);
      say(describeError(e), 'error');
      return false;
    } finally {
      busy.value = '';
    }
  }

  /**
   * 授权写入（必须在用户手势内）。
   * 统一走 ensureDirectoryPermission：已授权时只是空转，不会重复弹框。
   */
  async function reauthorize(): Promise<boolean> {
    busy.value = 'auth';
    try {
      const st = await ensureDirectoryPermission();
      await refresh();
      if (st === 'granted') say('已授权，之后的采集不会再问你');
      else if (st === 'unbound') say('当前不是指定目录模式，无需授权', 'error');
      else if (st === 'denied') say('浏览器里拒绝过该目录，请在站点设置里放行后重试', 'error');
      else say('还没拿到授权：请在侧边栏或看板里点一次「授权写入」', 'error');
      return st === 'granted';
    } catch (e) {
      console.error('[aick/dir]', e);
      say(describeError(e), 'error');
      return false;
    } finally {
      busy.value = '';
    }
  }

  async function unbind(): Promise<boolean> {
    busy.value = 'auth';
    try {
      await rpc('export.dir.unbind');
      await refresh();
      say('已解绑，已导出的文件不受影响');
      return true;
    } catch (e) {
      console.error('[aick/dir]', e);
      say(describeError(e), 'error');
      return false;
    } finally {
      busy.value = '';
    }
  }

  return {
    status,
    busy,
    subdir,
    notice,
    canFsa,
    bound,
    pathText,
    badgeText,
    badgeClass,
    hint,
    needsAuth,
    refresh,
    chooseDir,
    useDownloads,
    reauthorize,
    unbind,
  };
}
