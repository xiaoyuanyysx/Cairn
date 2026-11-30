/**
 * L1 · 命名 Port 通道（ARCHITECTURE ADR-02）
 *
 * 短请求走 sendMessage；进度型任务走 Port。Port 客户端每 20s ping 一次，
 * 用于续 SW 空闲计时；SW 重启后 onDisconnect 自动重连并补拉状态。
 */
import { browser } from 'wxt/browser';
import type { Envelope, EventMap, EventName } from './protocol';
import { PROTOCOL_VERSION, makeEvent } from './protocol';
import { PORT_NAMES, LIMITS, TICK_INTERVAL_MS, TICK_PORT_NAME, type PortName } from '@/utils/shared/constants';

/* ──────────────────────────── BG 侧 ──────────────────────────── */

interface HubEntry {
  port: { postMessage: (m: unknown) => void; disconnect: () => void };
  jobId?: string;
}

const hub = new Map<PortName, Set<HubEntry>>();

export function installPortHub(): void {
  browser.runtime.onConnect.addListener((port) => {
    // 节拍端口：只负责按固定节奏敲，不参与事件广播（见 TICK_PORT_NAME 注释）
    if (port.name === TICK_PORT_NAME) {
      const timer = setInterval(() => {
        try {
          port.postMessage(0);
        } catch {
          clearInterval(timer);
        }
      }, TICK_INTERVAL_MS);
      port.onDisconnect.addListener(() => clearInterval(timer));
      return;
    }

    const name = port.name as PortName;
    if (!PORT_NAMES.includes(name)) {
      port.disconnect();
      return;
    }
    const entry: HubEntry = { port };
    const set = hub.get(name) ?? new Set<HubEntry>();
    hub.set(name, set);
    set.add(entry);

    port.onMessage.addListener((msg: unknown) => {
      const m = msg as { kind?: string; jobId?: string };
      if (m?.kind === 'subscribe') entry.jobId = m.jobId;
      if (m?.kind === 'unsubscribe') entry.jobId = undefined;
      // ping 无需回包，收到即续命
    });

    port.onDisconnect.addListener(() => {
      set.delete(entry);
    });
  });
}

/** 向某个 Port 的订阅者推送事件；jobId 为空表示广播给该 Port 全部连接 */
export function publish<N extends EventName>(portName: PortName, name: N, payload: EventMap[N], jobId?: string): void {
  const set = hub.get(portName);
  if (!set?.size) return;
  const env = makeEvent(name, payload);
  for (const entry of set) {
    if (jobId && entry.jobId && entry.jobId !== jobId) continue;
    try {
      entry.port.postMessage(env);
    } catch {
      set.delete(entry);
    }
  }
}

/** 全局广播（evt.db.changed / settings / health / dir.permission），无接收者时静默 */
export async function broadcast<N extends EventName>(name: N, payload: EventMap[N]): Promise<void> {
  const env = makeEvent(name, payload);
  try {
    await browser.runtime.sendMessage(env);
  } catch {
    /* 没有打开的 UI 页，正常 */
  }
}

/* ──────────────────────────── UI 侧 ──────────────────────────── */

export interface JobPort {
  post: (msg: unknown) => void;
  close: () => void;
}

export interface JobPortOptions {
  onEvent: (name: EventName, payload: EventMap[EventName]) => void;
  onReconnect?: () => void;
  jobId?: string;
  /** 默认 true */
  heartbeat?: boolean;
}

/**
 * 建立命名 Port 并订阅事件。返回的 close() 同时停止心跳与重连。
 */
export function connectJobPort(name: PortName, opts: JobPortOptions): JobPort {
  let port: ReturnType<typeof browser.runtime.connect> | null = null;
  let closed = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  const open = () => {
    if (closed) return;
    port = browser.runtime.connect({ name });
    if (opts.jobId) port.postMessage({ kind: 'subscribe', jobId: opts.jobId });

    port.onMessage.addListener((msg: unknown) => {
      const env = msg as Envelope;
      if (!env || env.v !== PROTOCOL_VERSION || env.kind !== 'evt') return;
      opts.onEvent(env.method as EventName, env.payload as EventMap[EventName]);
    });

    port.onDisconnect.addListener(() => {
      if (closed) return;
      // SW 被回收 / 扩展重载：补拉一次状态再重连
      opts.onReconnect?.();
      setTimeout(open, 1_000);
    });

    if (opts.heartbeat !== false && !timer) {
      timer = setInterval(() => {
        try {
          port?.postMessage({ kind: 'ping' });
        } catch {
          /* 断开后由 onDisconnect 处理 */
        }
      }, LIMITS.PORT_HEARTBEAT_MS);
    }
  };

  open();

  return {
    post: (msg) => {
      try {
        port?.postMessage(msg);
      } catch {
        /* ignore */
      }
    },
    close: () => {
      closed = true;
      if (timer) clearInterval(timer);
      timer = null;
      try {
        port?.disconnect();
      } catch {
        /* ignore */
      }
      port = null;
    },
  };
}
