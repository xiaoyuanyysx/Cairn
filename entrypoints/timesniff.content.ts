/**
 * MAIN world 嗅探脚本：把站点自己请求回来的「消息时间」转交给内容脚本。
 *
 * 为什么必须跑在 MAIN world：内容脚本默认在隔离世界（ISOLATED），改 `window.fetch`
 * 拦不到页面自己的请求。这里用 `world: 'MAIN'` 在**页面脚本之前**装一层只读探针，
 * 原样返回响应，任何异常都吞掉 —— 探针坏了顶多拿不到时间，不能影响站点本身。
 *
 * 只转发「两样很小的东西」：这份响应里最晚的消息时间、以及会话列表里各会话的
 * 最后更新时间。响应体（可能几 MB）不跨世界传，避免结构化克隆把页面卡住。
 */
import { SNIFF_MAX_BYTES, extractSniff } from '@/utils/adapters/netsniff';
import { HOST_PERMISSIONS } from '@/utils/shared/constants';

export default defineContentScript({
  matches: HOST_PERMISSIONS,
  runAt: 'document_start',
  world: 'MAIN',
  allFrames: false,

  main() {
    const scope = window as unknown as { __aickSniff?: number };
    if (scope.__aickSniff) return;
    scope.__aickSniff = 1;

    /** 节流：同一瞬间几十个 JSON 响应时不重复解析 */
    let lastParse = 0;
    let seenBytes = 0;
    /**
     * 内容脚本是 `document_idle` 才注入的，首屏那几个请求可能早于它。
     * 留一个小环形缓冲，等内容脚本起来后要一次「补发」。
     */
    const buffer: Array<{ __aickSniff: 1; href: string; messageMax: number; sessions: unknown[] }> = [];

    window.addEventListener('message', (ev) => {
      if (ev.source !== window) return;
      const data = ev.data as { __aickSniffAsk?: number; __aickSniffPing?: number } | undefined;
      if (!data) return;
      // 探针是否装上了：内容脚本用这个区分「站点没有带时间的响应」和
      // 「标签页是扩展更新前打开的，探针根本没注入」
      if (data.__aickSniffPing === 1) {
        try {
          window.postMessage({ __aickSniffPong: 1 }, '*');
        } catch {
          /* 忽略 */
        }
        return;
      }
      if (data.__aickSniffAsk !== 1) return;
      for (const item of buffer) {
        if (item.href !== location.href) continue;
        try {
          window.postMessage(item, '*');
        } catch {
          /* 忽略 */
        }
      }
    });

    const forward = (text: string) => {
      try {
        const now = Date.now();
        if (now - lastParse < 60) return;
        lastParse = now;
        // 页面一开就全量扫会很卡：累计只读 24MB，之后只处理小响应
        const big = text.length > 512 * 1024;
        if (big && seenBytes > 24 * 1024 * 1024) return;
        if (big) seenBytes += text.length;
        if (text.length > SNIFF_MAX_BYTES) return;

        const head = text.trimStart()[0];
        if (head !== '{' && head !== '[') return;

        const summary = extractSniff(JSON.parse(text));
        if (!summary.messageMax && !summary.sessions.length) return;

        const payload = {
          __aickSniff: 1 as const,
          href: location.href,
          messageMax: summary.messageMax ?? 0,
          sessions: summary.sessions.slice(0, 400),
        };
        buffer.push(payload);
        if (buffer.length > 40) buffer.shift();
        window.postMessage(payload, '*');
      } catch {
        /* 响应不是 JSON / 结构超预期：静默跳过 */
      }
    };

    /* ── fetch ── */
    const origFetch = window.fetch;
    if (typeof origFetch === 'function') {
      window.fetch = function (this: unknown, ...args: Parameters<typeof fetch>) {
        const p = origFetch.apply(this, args);
        try {
          p.then((res) => {
            try {
              const ct = (res.headers.get('content-type') ?? '').toLowerCase();
              if (!ct.includes('json') && !ct.includes('text/plain')) return;
              const len = Number(res.headers.get('content-length') ?? 0);
              if (len > SNIFF_MAX_BYTES) return;
              res
                .clone()
                .text()
                .then(forward)
                .catch(() => undefined);
            } catch {
              /* 读响应头失败（opaque / 已消费）：跳过 */
            }
          }).catch(() => undefined);
        } catch {
          /* then 都挂了也不能影响原请求 */
        }
        return p;
      } as typeof window.fetch;
    }

    /* ── XMLHttpRequest（axios 默认走这里） ── */
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (
      this: XMLHttpRequest,
      ...args: Parameters<XMLHttpRequest['open']>
    ) {
      return origOpen.apply(this, args);
    } as typeof XMLHttpRequest.prototype.open;

    XMLHttpRequest.prototype.send = function (
      this: XMLHttpRequest,
      ...args: Parameters<XMLHttpRequest['send']>
    ) {
      try {
        this.addEventListener('load', () => {
          try {
            const type = this.responseType;
            if (type !== '' && type !== 'text' && type !== 'json') return;
            const text = type === 'json' ? JSON.stringify(this.response) : this.responseText;
            if (text) forward(text);
          } catch {
            /* responseText 不可读：跳过 */
          }
        });
      } catch {
        /* 老浏览器 / 被冻结的 XHR：跳过 */
      }
      return origSend.apply(this, args);
    } as typeof XMLHttpRequest.prototype.send;
  },
});
