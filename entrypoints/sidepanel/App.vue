<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { browser } from 'wxt/browser';
import type { TodayStats, AskResult } from '@/utils/shared/api-types';
import { SITE_TABLE } from '@/utils/shared/constants';
import type { SiteKey } from '@/utils/shared/types';
import { isHostMatch, truncateGrapheme } from '@/utils/shared/util';
import { describeError, toApiError } from '@/utils/shared/errors';
import { rpc } from '@/utils/messaging/client';
import {
  ensureDirectoryPermission,
  installAutoAuthorize,
  type DirPermissionState,
} from '@/utils/fs/authorize';
import StatCard from '@/components/base/StatCard.vue';
import DirBinding from '@/components/domain/DirBinding.vue';
import { useJobStore } from '@/stores/job';

/** 嵌入页面内小窗（iframe）时，额外提供收起按钮；侧边栏面板不带 */
const embedded = new URLSearchParams(location.search).has('embed');

const job = useJobStore();
const today = ref<TodayStats | null>(null);
const activeTab = ref<{ id: number; url: string } | null>(null);
const busy = ref(false);
/** 点了「停止采集」，等页面收尾 */
const stopping = ref(false);
const batchBusy = ref(false);
const banner = ref<{ text: string; kind: 'ok' | 'error' } | null>(null);
/** 目录写权限：prompt/denied 时给一条「去侧边栏授权」的提示（仅小窗里需要） */
const dirPerm = ref<DirPermissionState | null>(null);
let disposeAuth: (() => void) | null = null;
/** 授权成功后让 DirBinding 重新挂载一次，把徽标从「待授权」刷成「可写入」 */
const dirKey = ref(0);
watch(dirPerm, (now, before) => {
  if (now === 'granted' && before !== 'granted') dirKey.value += 1;
});

const query = ref('');
const answer = ref<AskResult | null>(null);
const blocked = ref(false);
const asking = ref(false);

const activeSite = computed<{ key: SiteKey; name: string } | null>(() => {
  if (!activeTab.value?.url) return null;
  try {
    const url = new URL(activeTab.value.url);
    for (const meta of Object.values(SITE_TABLE)) {
      if (meta.hosts.some((h) => isHostMatch(url, h))) return { key: meta.key, name: meta.name };
    }
  } catch {
    /* ignore */
  }
  return null;
});

const supportedSite = computed(() => activeSite.value?.name ?? null);

const captureJob = computed(() => job.capture);
/**
 * 面板里要展示的任务：运行中的全部（最多 3 个），没有运行中的就展示最近那次暂停的。
 * 多任务并行后只看「一个」会让用户以为别的任务没在跑。
 */
const batchJobs = computed(() => {
  // 只认 running/queued：任务写完终态后还要落盘索引、关窗口，那几秒里
  // 后台的「运行中列表」可能还带着它 —— 直接渲染就会留下一条 100% 的
  // 「批量抓取中」一直不消失
  const live = job.captures.filter((j) => j.status === 'running' || j.status === 'queued');
  if (live.length) return live;
  return job.latest?.status === 'paused' ? [job.latest] : [];
});
const batchRunning = computed(() => batchJobs.value.length > 0);
function batchPctOf(j: { done: number; total: number }): number {
  if (!j.total) return 0;
  return Math.min(100, Math.round((j.done / j.total) * 100));
}

function flash(text: string, kind: 'ok' | 'error' = 'ok') {
  banner.value = { text, kind };
  setTimeout(() => {
    if (banner.value?.text === text) banner.value = null;
  }, 3200);
}

function openDashboard(route: string) {
  void browser.tabs.create({ url: `${browser.runtime.getURL('/dashboard.html')}#${route}` });
}

/**
 * 当前标签页 = 唯一真源，必须实时跟随。
 *
 * 侧边栏/小窗是常驻页面：用户从千问切到 DeepSeek 时面板不会重载，
 * 只靠 onMounted 查一次会一直停在旧站点。所以订阅：
 * - tabs.onActivated：切标签页（最主要的一条）
 * - tabs.onUpdated（url 变更 / 加载完成）：同标签页内整页跳转、地址栏改地址
 * - tabs.onRemoved：关掉当前标签页后落到新激活的标签页
 * - windows.onFocusChanged：多窗口之间切换焦点
 *
 * 每次事件都回源查 tabs.query，而不是用事件参数拼状态：
 * 事件里的 url 在部分站点是空串，直接写会闪一下「不是支持的平台」。
 * 同站内的 SPA 换会话（URL 变了但站点没变）即使事件没触发也无所谓——
 * 标签只显示平台名，平台没变就不会错。
 */
async function syncActiveTab() {
  const tabs = await browser.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  const t = tabs[0];
  if (t?.id === undefined) return;
  const url = t.url ?? '';
  if (activeTab.value?.id === t.id && activeTab.value.url === url) return;
  activeTab.value = { id: t.id, url };
}

let disposeTabWatch: (() => void) | null = null;

function installTabWatch() {
  const onActivated = () => void syncActiveTab();
  const onUpdated = (tabId: number, info: { url?: string; status?: string }) => {
    // 只关心当前标签页；其它标签页只在拿到 url 变更时顺带对齐一次
    if (activeTab.value && tabId !== activeTab.value.id && !info.url) return;
    if (info.url || info.status === 'complete') void syncActiveTab();
  };
  const onFocus = (windowId: number) => {
    if (windowId === browser.windows.WINDOW_ID_NONE) return;
    void syncActiveTab();
  };
  const onRemoved = (tabId: number) => {
    if (tabId === activeTab.value?.id) void syncActiveTab();
  };
  browser.tabs.onActivated.addListener(onActivated);
  browser.tabs.onUpdated.addListener(onUpdated);
  browser.tabs.onRemoved.addListener(onRemoved);
  browser.windows.onFocusChanged.addListener(onFocus);
  disposeTabWatch = () => {
    browser.tabs.onActivated.removeListener(onActivated);
    browser.tabs.onUpdated.removeListener(onUpdated);
    browser.tabs.onRemoved.removeListener(onRemoved);
    browser.windows.onFocusChanged.removeListener(onFocus);
    disposeTabWatch = null;
  };
}

async function load() {
  today.value = await rpc('stats.today').catch(() => null);
  await syncActiveTab();
}

/**
 * 采集前确保目录可写：点击本身就是用户手势，正好用来补一次授权。
 * 小窗是跨域 iframe，FSA 授权框在里面弹不出来 → 只查状态，提示去侧边栏。
 */
async function ensureWritable(): Promise<boolean> {
  if (embedded) {
    const st = await rpc('export.dir.status').catch(() => null);
    if (!st?.bound) return true;
    dirPerm.value = st.permission;
    if (st.permission === 'granted') return true;
    flash('目录写权限未授权：点「侧边栏」打开后授权一次即可', 'error');
    return false;
  }
  const st = await ensureDirectoryPermission().catch(() => 'prompt' as DirPermissionState);
  dirPerm.value = st;
  if (st === 'granted' || st === 'unbound') return true;
  flash(
    st === 'denied'
      ? '浏览器里拒绝过该目录：请在地址栏站点设置里放行后重试'
      : '请在弹出的提示里点「允许」，授权一次后不再询问',
    'error',
  );
  return false;
}

async function captureNow() {
  if (!activeTab.value) return;
  busy.value = true;
  try {
    // 授权失败不阻断入库，只是不写文件（结果里会带 permission-denied）
    await ensureWritable();
    const res = await rpc('capture.active', { tabId: activeTab.value.id, exportNow: true });
    // 站点结构对不上适配器时（改版），解析会降级：当场标出来，
    // 否则「角色分不清 / 只有一段文本」会被当成新 bug
    const tag = res.degraded === 'snapshot' ? ' · 文本快照' : res.degraded === 'recovered' ? ' · 降级解析' : '';
    if (res.exported) flash(`已归档：${truncateGrapheme(res.title, 18)}（${res.messageCount} 条${tag}）`);
    else if (res.skipped && res.skipReason === 'unchanged') flash(`内容未变化，已跳过写文件${tag}`);
    else if (res.skipped && res.skipReason === 'no-directory') flash(`已入库；尚未选择保存目录${tag}`);
    else if (res.skipped && res.skipReason === 'permission-denied') flash(`已入库；目录权限失效，请点「授权写入」${tag}`, 'error');
    else flash(`已入库：${truncateGrapheme(res.title, 18)}（${res.messageCount} 条${tag}）`);
    await load();
  } catch (e) {
    // 用户自己点的停止：不是错误，别用红色提示
    if (toApiError(e).code === 'E_CANCELLED') flash('已停止采集，本次不写入');
    else flash(describeError(e), 'error');
  } finally {
    busy.value = false;
    stopping.value = false;
  }
}

/**
 * 停止采集。
 *
 * 翻屏不设时间预算（导完为止），所以必须给一个能叫停的按钮：
 * 否则遇到几百条的会话，按钮会一直转圈，用户只能关页面。
 */
async function stopCapture() {
  if (stopping.value) return;
  stopping.value = true;
  try {
    await rpc('capture.cancelActive', { tabId: activeTab.value?.id });
  } catch (e) {
    stopping.value = false;
    flash(describeError(e), 'error');
  }
}

/** 批量抓取当前站点的全部会话（弹窗与面板共用） */
/**
 * `sync` = 只抓库里没有的（默认，几十秒就能把新增补完）；
 * `recapture` = 清单里每条都重来一遍（会重写已抓过的文件，很慢）。
 */
async function startBatch(strategy: 'sync' | 'recapture' = 'sync') {
  const site = activeSite.value;
  if (!site) return;
  batchBusy.value = true;
  try {
    // 批量会连续写文件，先把授权拿到手，避免中途因为权限中断
    await ensureWritable();
    const { jobId } = await rpc('capture.job.start', {
      scope: 'sites',
      sites: [site.key],
      mode: 'full',
      strategy,
    });
    flash(
      `${site.name} ${strategy === 'sync' ? '同步抓取' : '重新抓取'}已启动（${jobId.slice(0, 6)}），请保持该标签页打开`,
    );
    await job.refreshCapture();
  } catch (e) {
    flash(describeError(e), 'error');
  } finally {
    batchBusy.value = false;
  }
}

/** 小窗头像旁的授权提示只能把人送去侧边栏：跨域 iframe 里弹不出授权框 */

async function cancelBatch(jobId?: string) {
  const id = jobId ?? captureJob.value?.jobId;
  if (!id) return;
  try {
    await rpc('capture.job.cancel', { jobId: id });
    await job.refreshCapture();
    flash('已取消批量抓取');
  } catch (e) {
    flash(describeError(e), 'error');
  }
}

async function resumeBatch(jobId?: string) {
  const id = jobId ?? captureJob.value?.jobId;
  if (!id) return;
  try {
    await rpc('capture.job.resume', { jobId: id });
    await job.refreshCapture();
    flash('已继续批量抓取');
  } catch (e) {
    flash(describeError(e), 'error');
  }
}

/**
 * 暂停：立刻停手，已抓到的照样入库/落盘，主标签页留着给「继续」复用。
 * 以前侧边栏只有「取消」（丢掉整轮进度），想中途让浏览器喘口气没有别的选择。
 */
async function pauseBatch(jobId?: string) {
  const id = jobId ?? captureJob.value?.jobId;
  if (!id) return;
  try {
    await rpc('capture.job.pause', { jobId: id });
    await job.refreshCapture();
    flash('已暂停批量抓取（点「继续」接着抓）');
  } catch (e) {
    flash(describeError(e), 'error');
  }
}

function closeEmbed() {
  window.parent?.postMessage({ source: 'aick', type: 'popup:close' }, '*');
}

/** 小窗里进侧边栏：Firefox 走 sidebarAction，Chrome/Edge 走 sidePanel.open */
async function openSidePanel() {
  const sp = (
    browser as unknown as {
      sidePanel?: { open: (o: { windowId?: number; tabId?: number }) => Promise<void> };
    }
  ).sidePanel;
  const sidebar = (browser as unknown as { sidebarAction?: { open: () => Promise<void> } }).sidebarAction;
  try {
    if (sidebar) {
      await sidebar.open();
      return;
    }
    if (!sp) throw new Error('no-side-panel');
    const win = await browser.windows.getCurrent();
    await sp.open(win?.id !== undefined ? { windowId: win.id } : {});
  } catch {
    flash('当前浏览器不支持侧边栏，可点「看板」查看完整界面', 'error');
  }
}

watch(
  () => captureJob.value?.status,
  (status, prev) => {
    if (prev && status === 'completed' && prev !== 'completed') {
      const done = captureJob.value?.done ?? 0;
      const failed = captureJob.value?.failed?.length ?? 0;
      if (failed) flash(`批量抓取结束：成功 ${done} 条，失败 ${failed} 条（详见站点管理）`);
      else flash(`批量抓取完成：成功 ${done} 条`);
      void load();
    }
  },
);

async function send(skipIntent = false) {
  const text = query.value.trim();
  if (!text || asking.value) return;
  asking.value = true;
  blocked.value = false;
  try {
    if (!skipIntent) {
      const intent = await rpc('intent.judge', { query: text });
      if (intent.blocked) {
        blocked.value = true;
        answer.value = null;
        return;
      }
    }
    answer.value = await rpc('ai.ask', { query: text, allowOverride: skipIntent }, { timeoutMs: 120_000 });
    query.value = '';
  } catch (e) {
    flash(describeError(e), 'error');
  } finally {
    asking.value = false;
  }
}

onMounted(async () => {
  await load();
  installTabWatch();
  job.attach();
  await job.refreshCapture();
  // 打开面板就先探一次权限；未授权时用户第一次点击会自动补一次。
  // 小窗（跨域 iframe）里 FSA 用不了，只查状态用于提示，不做授权尝试。
  if (embedded) {
    void rpc('export.dir.status')
      .then((st) => {
        dirPerm.value = st.bound ? st.permission : 'unbound';
      })
      .catch(() => undefined);
  } else {
    disposeAuth = installAutoAuthorize({ onState: (s) => (dirPerm.value = s) });
  }
});

onUnmounted(() => {
  job.detach();
  disposeTabWatch?.();
  disposeAuth?.();
});
</script>

<template>
  <div class="panel" :class="{ embedded }">
    <header class="row-between" :class="{ 'embed-head': embedded }">
      <div>
        <div class="brand">AI 对话沉淀</div>
        <div class="small muted">{{ today?.date ?? '—' }}</div>
      </div>
      <div class="row" style="gap: 4px">
        <button v-if="embedded" class="btn btn-sm" title="在侧边栏打开" @click="openSidePanel">侧边栏</button>
        <button class="btn btn-sm" @click="openDashboard('/overview')">看板</button>
        <button v-if="embedded" class="btn btn-sm" title="收起小窗" @click="closeEmbed">×</button>
      </div>
    </header>

    <div v-if="banner" class="banner" :class="banner.kind">{{ banner.text }}</div>

    <section class="grid grid-3">
      <StatCard
        label="今日会话"
        :value="today?.conv.value ?? 0"
        :pct="today?.conv.pct ?? null"
        clickable
        @click="openDashboard('/overview')"
      />
      <StatCard
        label="今日消息"
        :value="today?.msg.value ?? 0"
        :pct="today?.msg.pct ?? null"
        clickable
        @click="openDashboard('/trends')"
      />
      <StatCard
        label="今日字数"
        :value="(today?.chars.value ?? 0).toLocaleString()"
        :pct="today?.chars.pct ?? null"
        :hint="`≈${today?.tokenEst ?? 0} token`"
        clickable
        @click="openDashboard('/trends')"
      />
    </section>

    <section
      v-if="(today?.pending.unassigned ?? 0) > 0 || (today?.pending.healthWarnings ?? 0) > 0"
      class="card stack"
      style="gap: 6px"
    >
      <div class="section-title" style="margin: 0">待处理</div>
      <div
        v-if="(today?.pending.unassigned ?? 0) > 0"
        class="pending-row"
        @click="openDashboard('/classify?scope=unassigned')"
      >
        <span class="badge warn">{{ today?.pending.unassigned }} 条未分类</span>
        <span class="small muted">去分类 →</span>
      </div>
      <div
        v-if="(today?.pending.healthWarnings ?? 0) > 0"
        class="pending-row"
        @click="openDashboard('/sites?health=warning')"
      >
        <span class="badge danger">{{ today?.pending.healthWarnings }} 个站点抓取异常</span>
        <span class="small muted">查看 →</span>
      </div>
    </section>

    <section class="stack">
      <div class="grid grid-2">
        <button
          v-if="!busy"
          class="btn btn-primary"
          :disabled="!supportedSite"
          @click="captureNow"
        >
          下载当前对话
        </button>
        <button v-else class="btn" :disabled="stopping" @click="stopCapture">
          {{ stopping ? '正在停止…' : '停止采集' }}
        </button>
        <!-- 批量抓取不再「一次只能跑一个」：同一个站点也可以再开一个任务，
             两个任务各用各的标签页/窗口，互不干扰 -->
        <button
          class="btn btn-primary"
          :disabled="!supportedSite || batchBusy"
          title="只抓还没有的会话（已抓过的跳过）"
          @click="startBatch('sync')"
        >
          {{ batchBusy ? '启动中…' : '同步抓取' }}
        </button>
        <button
          class="btn"
          :disabled="!supportedSite || batchBusy"
          title="清单里每条都重新抓一遍（慢）"
          @click="startBatch('recapture')"
        >
          全部重抓
        </button>
      </div>
      <div class="small muted" style="text-align: center">
        <template v-if="busy">正在逐屏读取全部消息…长对话需要几分钟，可点「停止采集」</template>
        <template v-else-if="supportedSite">当前页面：{{ supportedSite }}</template>
        <template v-else>当前页面不是支持的 AI 平台</template>
      </div>

      <div v-if="embedded && (dirPerm === 'prompt' || dirPerm === 'denied')" class="auth-tip">
        <span class="small">小窗里弹不出目录授权框，去侧边栏授权一次即可</span>
        <button class="btn btn-sm btn-primary" @click="openSidePanel">去侧边栏</button>
      </div>

      <div v-for="j in batchJobs" :key="j.jobId" class="batch-box">
        <div class="row-between small">
          <span>
            {{ j.status === 'paused' ? '批量抓取已暂停' : '批量抓取中' }}
            <span class="muted">· {{ j.currentSite ?? '' }}</span>
            <span v-if="batchJobs.length > 1" class="muted mono">· {{ j.jobId.slice(0, 6) }}</span>
          </span>
          <span class="muted mono">{{ j.done }} / {{ j.total }}</span>
        </div>
        <div class="bar"><i :style="{ width: `${batchPctOf(j)}%` }" /></div>
        <div class="row" style="gap: 4px">
          <button
            v-if="j.status === 'running' || j.status === 'queued'"
            class="btn btn-sm"
            title="立刻停手（已抓到的照样保存），之后可点「继续」接着抓"
            @click="pauseBatch(j.jobId)"
          >
            暂停
          </button>
          <button v-if="j.status === 'paused'" class="btn btn-sm btn-primary" @click="resumeBatch(j.jobId)">
            继续
          </button>
          <button class="btn btn-sm btn-danger" @click="cancelBatch(j.jobId)">取消</button>
          <button class="btn btn-sm" @click="openDashboard('/sites')">查看详情</button>
        </div>
      </div>

      <div class="grid grid-2">
        <button class="btn" @click="openDashboard('/sites')">站点管理</button>
        <button class="btn" @click="openDashboard('/library')">本地文档</button>
      </div>
    </section>

    <section class="card dir-card">
      <DirBinding v-if="!embedded" :key="dirKey" compact @changed="load" />
      <div v-else class="row-between">
        <div>
          <div class="section-title" style="margin: 0">保存位置</div>
          <div class="small muted">文件夹选择需在侧边栏或看板里完成</div>
        </div>
        <button class="btn btn-sm" @click="openDashboard('/settings')">去设置</button>
      </div>
    </section>

    <section class="card stack" style="gap: 8px">
      <div class="section-title" style="margin: 0">AI 助手</div>
      <textarea
        v-model="query"
        rows="3"
        placeholder="问点关于你本地会话的问题，例如「上周关于 SQL 的会话都聊了什么」"
        @keydown.ctrl.enter="send()"
      />
      <div class="row-between">
        <span class="small muted">Ctrl+Enter 发送</span>
        <button class="btn btn-primary btn-sm" :disabled="!query.trim() || asking" @click="send()">
          {{ asking ? '思考中…' : '发送' }}
        </button>
      </div>

      <div v-if="blocked" class="block-card">
        <div class="small">这句话更像通用知识提问，不会发送到你的 AI 服务。</div>
        <button class="btn btn-sm" style="margin-top: 6px" @click="send(true)">仍然发送</button>
      </div>

      <div v-if="answer" class="answer">
        <div
          v-if="answer.retrieved === 0"
          class="small"
          style="margin-bottom: 6px; color: var(--danger, #c0392b)"
        >
          {{
            answer.totalConversations === 0
              ? '本地还没有会话：先抓取几条再问。'
              : '没检索到相关会话，回答只能靠模型猜。到「设置 → 维护」点一次「重建统计（全部）」建立索引后重试。'
          }}
        </div>
        <div class="answer-text">{{ answer.answer }}</div>
        <div v-if="answer.citations.length" class="cites">
          <div class="small muted" style="margin-bottom: 4px">来源</div>
          <div v-for="(c, i) in answer.citations" :key="c.convId" class="cite small">
            [{{ i + 1 }}] {{ c.title }} · {{ c.snippet }}
          </div>
        </div>
        <div class="small muted" style="margin-top: 6px">
          ≈ {{ answer.tokensIn + answer.tokensOut }} token · ￥{{ answer.costEst.toFixed(4) }}
          <span v-if="answer.retrieved"> · 参考 {{ answer.retrieved }} 条会话</span>
        </div>
      </div>
    </section>

    <footer class="small muted" style="text-align: center; padding-bottom: 10px">
      数据只存在本机 · 唯一外发是你配置的 AI 服务
    </footer>
  </div>
</template>

<style scoped>
.panel {
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.panel.embedded {
  padding: 12px;
}
.embed-head {
  padding-right: 22px; /* 给页面内小窗的关闭按钮留位 */
}
.batch-box {
  border: 1px solid var(--border);
  background: var(--surface-2);
  border-radius: 8px;
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.auth-tip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  border: 1px dashed var(--warn);
  background: var(--warn-weak);
  color: var(--warn);
  border-radius: 8px;
  padding: 6px 8px;
}
.brand {
  font-weight: 650;
  font-size: 14px;
}
.banner {
  border-radius: 8px;
  padding: 7px 10px;
  font-size: 12px;
  background: var(--brand-weak);
  color: var(--brand);
}
.banner.error {
  background: var(--danger-weak);
  color: var(--danger);
}
.dir-card {
  padding: 10px 12px;
}
.pending-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  cursor: pointer;
  padding: 4px 0;
}
.block-card {
  border: 1px dashed var(--warn);
  background: var(--warn-weak);
  border-radius: 8px;
  padding: 8px 10px;
}
.answer {
  border-top: 1px solid var(--border);
  padding-top: 8px;
}
.answer-text {
  white-space: pre-wrap;
  font-size: 12.5px;
}
.cites {
  margin-top: 8px;
  border-left: 2px solid var(--border);
  padding-left: 8px;
}
.cite {
  color: var(--text-2);
  margin-bottom: 4px;
}
</style>
