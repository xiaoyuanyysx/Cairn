<script setup lang="ts">
/**
 * 设置（PRD §6.3-10）
 * 目录绑定、采集、分类、AI、意图、界面、隐私、存储与诊断
 */
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { rpc } from '@/utils/messaging/client';
import type { BackupResult, ProviderTestResult, StorageEstimate } from '@/utils/shared/api-types';
import type { DeepPartial, ProviderConfig, Settings } from '@/utils/shared/types';
import { describeError } from '@/utils/shared/errors';
import { probeSummary } from '@/utils/adapters/diagnostics';
import { useSettingsStore } from '@/stores/settings';
import { useSchemeStore } from '@/stores/scheme';
import { useUiStore } from '@/stores/ui';
import EmptyState from '@/components/base/EmptyState.vue';
import DirBinding from '@/components/domain/DirBinding.vue';
import { dateTimeMinute } from '@/utils/shared/util';

const settings = useSettingsStore();
const scheme = useSchemeStore();
const ui = useUiStore();

const s = computed(() => settings.settings);
const storage = ref<StorageEstimate | null>(null);
const busy = ref('');

const form = reactive({
  capture: {
    autoSync: false,
    intervalMs: 300,
    retry: 1,
    failThreshold: 3,
    concurrency: 4,
    parallelWindows: true,
    saveOnStop: true,
  },
  classify: { allowAiOverwriteManual: false, batchSize: 10 },
  ai: { defaultModelId: '', cheapModelId: '', budgetDaily: 0, budgetMonthly: 0, timeoutMs: 45000 },
  intent: { enabled: true, level1: false, allowListText: '' },
  ui: { siteSort: 'fixed' as 'fixed' | 'recent', pageSize: 50, autoPopup: true, floatingLauncher: true },
  privacy: { keepIntentQuery: false },
});

function syncForm(v: Settings | null) {
  if (!v) return;
  form.capture = { ...v.capture };
  form.classify = { allowAiOverwriteManual: v.classify.allowAiOverwriteManual, batchSize: v.classify.batchSize };
  form.ai = {
    defaultModelId: v.ai.defaultModelId,
    cheapModelId: v.ai.cheapModelId,
    budgetDaily: v.ai.budgetDaily ?? 0,
    budgetMonthly: v.ai.budgetMonthly ?? 0,
    timeoutMs: v.ai.timeoutMs,
  };
  form.intent = { enabled: v.intent.enabled, level1: v.intent.level1, allowListText: v.intent.allowList.join('\n') };
  form.ui = { ...v.ui };
  form.privacy = { ...v.privacy };
}

watch(
  () => settings.settings,
  (v) => syncForm(v),
  { immediate: true },
);

async function loadAll() {
  if (!settings.settings) await settings.load();
  if (!scheme.loaded) await scheme.load();
  await loadStorage();
}

async function loadStorage() {
  try {
    storage.value = await rpc('storage.estimate');
  } catch {
    storage.value = null;
  }
}

onMounted(loadAll);

/* ── 保存 ── */

function buildPatch(): DeepPartial<Settings> {
  return {
    capture: { ...form.capture },
    classify: { ...form.classify },
    ai: {
      defaultModelId: form.ai.defaultModelId,
      cheapModelId: form.ai.cheapModelId,
      timeoutMs: form.ai.timeoutMs,
      ...(form.ai.budgetDaily > 0 ? { budgetDaily: form.ai.budgetDaily } : {}),
      ...(form.ai.budgetMonthly > 0 ? { budgetMonthly: form.ai.budgetMonthly } : {}),
    },
    intent: {
      enabled: form.intent.enabled,
      level1: form.intent.level1,
      allowList: form.intent.allowListText
        .split('\n')
        .map((x) => x.trim())
        .filter(Boolean),
    },
    ui: { ...form.ui },
    privacy: { ...form.privacy },
  };
}

async function save() {
  busy.value = 'save';
  try {
    await settings.patch(buildPatch());
    ui.showToast('设置已保存');
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  } finally {
    busy.value = '';
  }
}

async function resetScope(scope: 'capture' | 'classify' | 'ai' | 'intent' | 'ui') {
  if (!window.confirm('把这一组设置恢复默认值？')) return;
  try {
    await settings.reset(scope);
    syncForm(settings.settings);
    ui.showToast('已恢复默认');
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  }
}

/* ── Provider ── */

const pKind = ref<ProviderConfig['kind']>('openai');
const pLabel = ref('');
const pBaseUrl = ref('https://api.deepseek.com/v1');
const pKey = ref('');
const pModels = ref('deepseek-chat,deepseek-reasoner');

const providers = computed(() => s.value?.ai.providers ?? []);
const modelOptions = computed(() =>
  providers.value.flatMap((p) =>
    p.models.map((m) => ({ ref: `${p.id}/${m.id}`, label: `${p.label} · ${m.label || m.id}`, hasKey: p.hasKey })),
  ),
);

async function addProvider() {
  const models = pModels.value
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
    .map((id) => ({ id, label: id }));
  if (!pLabel.value.trim() || !pBaseUrl.value.trim() || !models.length) {
    ui.showToast('请填名称、baseUrl 和至少一个模型', 'error');
    return;
  }
  busy.value = 'provider';
  try {
    await rpc('ai.provider.upsert', {
      provider: {
        id: `${pKind.value}-${Date.now().toString(36)}`,
        kind: pKind.value,
        label: pLabel.value.trim(),
        baseUrl: pBaseUrl.value.trim().replace(/\/+$/, ''),
        models,
      },
      ...(pKey.value.trim() ? { apiKey: pKey.value.trim() } : {}),
    });
    pLabel.value = '';
    pKey.value = '';
    await settings.load();
    ui.showToast('服务已保存');
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  } finally {
    busy.value = '';
  }
}

async function removeProvider(p: ProviderConfig) {
  if (!window.confirm(`删除「${p.label}」？已存的 Key 会一并清除。`)) return;
  try {
    await rpc('ai.provider.remove', { id: p.id });
    await settings.load();
    ui.showToast('已删除');
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  }
}

/**
 * 更新已有服务的 Key。
 *
 * 之前只能在「添加服务」时填 Key，配好之后想换一把 Key 就没有入口了 ——
 * 用户只能删了重建，而删掉会连 provider id 一起变（默认模型引用全部失效）。
 */
async function updateKey(p: ProviderConfig) {
  const typed = window.prompt(`粘贴 ${p.label} 的新 API Key（只存本机，界面只显示掩码）`);
  const key = typed?.trim();
  if (!key) return;
  busy.value = p.id;
  try {
    await rpc('ai.provider.upsert', {
      provider: { id: p.id, kind: p.kind, label: p.label, baseUrl: p.baseUrl, models: p.models },
      apiKey: key,
    });
    await settings.load();
    ui.showToast('Key 已更新');
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  } finally {
    busy.value = '';
  }
}

const testResult = ref<Record<string, ProviderTestResult>>({});

async function testProvider(p: ProviderConfig) {
  const model = p.models[0]?.id;
  if (!model) {
    ui.showToast('该服务没配模型', 'error');
    return;
  }
  busy.value = p.id;
  try {
    testResult.value = { ...testResult.value, [p.id]: await rpc('ai.provider.test', { providerId: p.id, modelId: model }) };
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  } finally {
    busy.value = '';
  }
}

async function setDefault(kind: 'default' | 'cheap', e: Event) {
  const modelRef = (e.target as HTMLSelectElement).value;
  try {
    const next = await rpc('ai.model.setDefault', { modelRef, ...(kind === 'cheap' ? { cheap: true } : {}) });
    if (settings.settings) settings.settings.ai = next;
    syncForm(settings.settings);
    ui.showToast('默认模型已更新');
  } catch (err) {
    ui.showToast(describeError(err), 'error');
  }
}

/* ── 方案 ── */

/* ── 存储与诊断 ── */

async function clearCache(what: 'keywords' | 'aiCache' | 'exported' | 'all') {
  if (!window.confirm('清理缓存不影响会话正文与已写出的文件。继续？')) return;
  try {
    const res = await rpc('storage.clearCache', { what });
    await loadStorage();
    ui.showToast(`已释放 ${(res.freedBytes / 1024).toFixed(1)} KB`);
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  }
}

/** 重建倒排索引：历史会话、或改过分词规则后，AI 问答召回为空时用 */
async function reindex() {
  busy.value = 'reindex';
  try {
    const res = await rpc('stats.rebuild', { scope: 'all' }, { timeoutMs: 180_000 });
    ui.showToast(`已重建 ${res.rebuilt} 天的统计与检索索引`);
    await loadStorage();
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  } finally {
    busy.value = '';
  }
}

const backup = ref<BackupResult | null>(null);

async function doBackup() {
  busy.value = 'backup';
  try {
    backup.value = await rpc('db.backup', { includeMessages: true });
    ui.showToast(`已导出 ${backup.value.conversations} 条会话`);
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  } finally {
    busy.value = '';
  }
}

async function wipe() {
  const typed = window.prompt('这会清空本机全部会话与分类，输入 DELETE 确认');
  if (typed !== 'DELETE') return;
  try {
    const res = await rpc('db.wipe', { confirm: 'DELETE' });
    ui.showToast(`已清空，保留 ${res.filesKept} 个本地文件`);
    await Promise.all([loadStorage(), settings.load(), scheme.load()]);
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  }
}

async function downloadDiagnostics() {
  busy.value = 'diag';
  try {
    const bundle = await rpc('system.diagnostics', { include: ['logs', 'db', 'ai', 'settings'] });
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `aick-diagnostics-${bundle.generatedAt.slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    ui.showToast('诊断包已生成');
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  } finally {
    busy.value = '';
  }
}

/**
 * 导出页面快照：只含解析结果摘要（每条消息前 60 字）+ 结构统计，
 * 用来判断「抓不全」是站点改版、懒加载，还是选择器没命中。
 */
async function downloadPageProbe() {
  busy.value = 'probe';
  try {
    // 并行探测多个站点页面，但单页要遍历 DOM：默认 10 秒的 RPC 超时太短。
    // 90 秒是「6 个页面同时跑、其中一页特别重（ChatGPT 20 万字符 DOM）」的余量
    const bundle = await rpc('debug.probe', {}, { timeoutMs: 90_000 });
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `aick-page-probe-${bundle.generatedAt.slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);

    const first = bundle.pages[0];
    if (first) {
      // 0 轮时把「内容在 iframe / shadow DOM / 侧边栏候选被挡掉」直接写进提示，
      // 用户不用打开 JSON 就知道下一步该看什么
      ui.showToast(
        bundle.pages.length > 1
          ? `已导出 ${bundle.pages.length} 个页面：${probeSummary(first)}`
          : probeSummary(first),
      );
    } else {
      ui.showToast(bundle.skipped[0]?.reason ?? '没有可导出的站点页面', 'error');
    }
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  } finally {
    busy.value = '';
  }
}

async function reloadAdapters() {  try {
    const res = await rpc('system.reloadAdapters');
    ui.showToast(`已重载 ${res.reloaded} 个适配器`);
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  }
}

const bytes = (n: number) => {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
};

</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>设置</h1>
        <div class="sub">所有配置只存本机</div>
      </div>
      <button class="btn btn-primary" :disabled="busy === 'save'" @click="save">
        {{ busy === 'save' ? '保存中…' : '保存设置' }}
      </button>
    </div>

    <div v-if="!s" class="card"><EmptyState text="正在读取设置…" /></div>

    <template v-else>
      <div class="card section">
        <DirBinding />
      </div>

      <div class="card section">
        <div class="card-title">
          <h2>采集</h2>
          <button class="btn btn-sm btn-ghost" @click="resetScope('capture')">恢复默认</button>
        </div>
        <div class="grid grid-3">
          <label class="field">
            <span>自动同步</span>
            <label class="row small"><input v-model="form.capture.autoSync" type="checkbox" style="width: auto" /> 离开页面时自动采集</label>
          </label>
          <label class="field">
            <span>会话间隔（ms）</span>
            <input v-model.number="form.capture.intervalMs" type="number" min="120" max="3000" step="20" />
            <span class="hint">批量采集时两条会话之间的等待。默认 300；调小更快，但风控风险略高</span>
          </label>
          <label class="field">
            <span>失败重试次数</span>
            <input v-model.number="form.capture.retry" type="number" min="0" max="3" />
          </label>
          <label class="field">
            <span>连续空采告警阈值</span>
            <input v-model.number="form.capture.failThreshold" type="number" min="2" max="10" />
          </label>
          <label class="field">
            <span>并发 worker</span>
            <input v-model.number="form.capture.concurrency" type="number" min="1" max="8" />
            <span class="hint">
              1 = 逐条串行；4（默认）会另开 3 个 worker 并行采集，每个 worker 各自处理一条会话
            </span>
          </label>
          <label class="field">
            <span>并行窗口</span>
            <label class="row small">
              <input v-model="form.capture.parallelWindows" type="checkbox" style="width: auto" />
              每个 worker 用独立窗口（默认开）
            </label>
            <span class="hint">
              同一个窗口里只有一个标签页是可见的，其余会被浏览器节流（计时器压到 ≥1 秒）且站点虚拟列表常常不渲染 ——
              这才是以前「开了多线程也没同时跑」的原因。关掉它省窗口，但很多站点会退回串行。
            </span>
          </label>

          <label class="field">
            <span>停止时保存已抓内容</span>
            <label class="row small">
              <input v-model="form.capture.saveOnStop" type="checkbox" style="width: auto" />
              暂停/取消时把抓到但还没写成文件的会话补导出（默认开）
            </label>
            <span class="hint">
              关掉它只省「停止时的那一次写盘」：库里仍有记录，缺的文件要等下次导出才补上。
            </span>
          </label>
        </div>
      </div>

      <div class="card section">
        <div class="card-title">
          <h2>分类</h2>
          <button class="btn btn-sm btn-ghost" @click="resetScope('classify')">恢复默认</button>
        </div>
        <div class="grid grid-2">
          <label class="field">
            <span>AI 覆盖人工归档</span>
            <label class="row small">
              <input v-model="form.classify.allowAiOverwriteManual" type="checkbox" style="width: auto" />
              默认关闭，开启后 AI 会重排手工改过的会话
            </label>
          </label>
          <label class="field">
            <span>每批会话数</span>
            <input v-model.number="form.classify.batchSize" type="number" min="8" max="12" />
            <span class="hint">8–12，过大易触发上下文截断</span>
          </label>
        </div>

        <div class="section-title" style="margin-top: 14px">分类方案 / AI 分类</div>
        <div class="row-between" style="padding: 6px 0">
          <span class="small muted">
            方案的新建、切换、删除，以及 AI 批量分类与分类建议，都放在「分类管理」里
          </span>
          <RouterLink class="btn btn-sm" to="/classify">去分类管理 →</RouterLink>
        </div>
      </div>

      <div class="card section">
        <div class="card-title">
          <h2>AI 服务</h2>
          <span class="small muted">Key 只存本机，界面只显示掩码</span>
        </div>

        <div v-if="providers.length" class="stack" style="gap: 8px">
          <div v-for="p in providers" :key="p.id" class="provider">
            <div class="row-between">
              <div>
                <strong>{{ p.label }}</strong>
                <span class="badge" style="margin-left: 6px">{{ p.kind }}</span>
                <div class="small muted mono">{{ p.baseUrl }}</div>
              </div>
              <div class="row">
                <span v-if="p.kind !== 'ollama'" class="badge" :class="p.hasKey ? 'ok' : 'danger'">
                  {{ p.hasKey ? '已配置 Key' : '未配置 Key' }}
                </span>
                <span class="small mono muted">{{ p.apiKeyMask ?? (p.kind === 'ollama' ? '本地无需 Key' : '—') }}</span>
                <button v-if="p.kind !== 'ollama'" class="btn btn-sm" @click="updateKey(p)">改 Key</button>
                <button class="btn btn-sm" :disabled="busy === p.id" @click="testProvider(p)">测试</button>
                <button class="btn btn-sm btn-danger" @click="removeProvider(p)">删除</button>
              </div>
            </div>
            <div v-if="testResult[p.id]" class="small" :class="testResult[p.id]!.ok ? 'ok-text' : 'error-text'">
              {{ testResult[p.id]!.ok ? `连通 · ${testResult[p.id]!.latencyMs}ms · ${testResult[p.id]!.model}` : testResult[p.id]!.error?.message }}
            </div>
            <div class="small muted">模型：{{ p.models.map((m) => m.label || m.id).join('、') || '未配置' }}</div>
          </div>
        </div>
        <EmptyState v-else icon="✦" text="还没有 AI 服务" hint="填 OpenAI 兼容地址即可，或本地 Ollama" />

        <div class="grid grid-2" style="margin-top: 12px">
          <label class="field">
            <span>类型</span>
            <select v-model="pKind">
              <option value="openai">OpenAI 兼容</option>
              <option value="anthropic">Anthropic</option>
              <option value="gemini">Gemini</option>
              <option value="ollama">本地 Ollama</option>
            </select>
          </label>
          <label class="field">
            <span>显示名称</span>
            <input v-model="pLabel" placeholder="例如 DeepSeek" />
          </label>
          <label class="field">
            <span>baseUrl（不含 /chat/completions）</span>
            <input v-model="pBaseUrl" placeholder="https://api.deepseek.com/v1" />
          </label>
          <label class="field">
            <span>API Key</span>
            <input v-model="pKey" type="password" placeholder="sk-…" autocomplete="off" />
          </label>
          <label class="field" style="grid-column: span 2">
            <span>模型 id（逗号分隔）</span>
            <input v-model="pModels" placeholder="deepseek-chat,deepseek-reasoner" />
          </label>
        </div>
        <button class="btn btn-primary" style="margin-top: 8px" :disabled="busy === 'provider'" @click="addProvider">
          添加服务
        </button>

        <div class="grid grid-2" style="margin-top: 14px">
          <label class="field">
            <span>默认模型</span>
            <select :value="s?.ai.defaultModelId" @change="setDefault('default', $event)">
              <option value="">未设置</option>
              <option v-for="m in modelOptions" :key="m.ref" :value="m.ref">{{ m.label }}{{ m.hasKey ? '' : '（无 Key）' }}</option>
            </select>
          </label>
          <label class="field">
            <span>廉价模型（意图 Level 1 / 粗筛）</span>
            <select :value="s?.ai.cheapModelId" @change="setDefault('cheap', $event)">
              <option value="">未设置</option>
              <option v-for="m in modelOptions" :key="m.ref" :value="m.ref">{{ m.label }}</option>
            </select>
          </label>
          <label class="field">
            <span>每日预算（元，0 = 不限）</span>
            <input v-model.number="form.ai.budgetDaily" type="number" min="0" step="0.5" />
          </label>
          <label class="field">
            <span>每月预算（元，0 = 不限）</span>
            <input v-model.number="form.ai.budgetMonthly" type="number" min="0" step="1" />
          </label>
          <label class="field">
            <span>请求超时（ms）</span>
            <input v-model.number="form.ai.timeoutMs" type="number" min="5000" max="120000" step="1000" />
          </label>
        </div>
      </div>

      <div class="card section">
        <div class="card-title">
          <h2>意图闸门</h2>
          <button class="btn btn-sm btn-ghost" @click="resetScope('intent')">恢复默认</button>
        </div>
        <div class="stack" style="gap: 8px">
          <label class="row small">
            <input v-model="form.intent.enabled" type="checkbox" style="width: auto" />
            启用本地意图判断（Level 0 纯同步，零网络）
          </label>
          <label class="row small">
            <input v-model="form.intent.level1" type="checkbox" style="width: auto" />
            启用 Level 1 小模型复核（需要配置廉价模型）
          </label>
          <label class="field">
            <span>白名单短语（每行一条，命中直接放行）</span>
            <textarea v-model="form.intent.allowListText" rows="4" placeholder="整理我的对话&#10;导出这份文档" />
          </label>
        </div>
      </div>

      <div class="card section">
        <div class="card-title">
          <h2>界面与隐私</h2>
          <button class="btn btn-sm btn-ghost" @click="resetScope('ui')">恢复默认</button>
        </div>
        <div class="grid grid-3">
          <label class="field">
            <span>站点排序</span>
            <select v-model="form.ui.siteSort">
              <option value="fixed">固定顺序</option>
              <option value="recent">最近活跃</option>
            </select>
          </label>
          <label class="field">
            <span>每页条数</span>
            <input v-model.number="form.ui.pageSize" type="number" min="10" max="200" />
          </label>
          <label class="field">
            <span>自动弹出小窗</span>
            <label class="row small">
              <input v-model="form.ui.autoPopup" type="checkbox" style="width: auto" />
              仅当浏览器不支持侧边栏时，进入站点自动弹小窗
            </label>
          </label>
          <label class="field">
            <span>显示悬浮球</span>
            <label class="row small">
              <input v-model="form.ui.floatingLauncher" type="checkbox" style="width: auto" />
              页面上常驻一个入口球（左键开侧边栏，右键退出）
            </label>
          </label>
          <label class="field">
            <span>保留原始提问</span>
            <label class="row small">
              <input v-model="form.privacy.keepIntentQuery" type="checkbox" style="width: auto" />
              默认只存哈希
            </label>
          </label>
        </div>
      </div>

      <div class="card section">
        <div class="card-title">
          <h2>存储</h2>
          <button class="btn btn-sm" @click="loadStorage">刷新</button>
        </div>
        <div v-if="storage">
          <div class="row-between small">
            <span>{{ bytes(storage.usageBytes) }} / {{ bytes(storage.quotaBytes) }}</span>
            <span class="muted">{{ storage.pct.toFixed(2) }}%</span>
          </div>
          <div class="bar" style="margin: 6px 0 10px"><i :style="{ width: `${Math.min(100, storage.pct)}%` }" /></div>
          <div class="row" style="flex-wrap: wrap; gap: 6px">
            <button class="btn btn-sm" @click="clearCache('keywords')">清关键词缓存</button>
            <button class="btn btn-sm" @click="clearCache('aiCache')">清 AI 缓存</button>
            <button class="btn btn-sm" @click="clearCache('exported')">清落盘记录</button>
            <button class="btn btn-sm" :disabled="busy === 'reindex'" @click="reindex">
              {{ busy === 'reindex' ? '重建中…' : '重建检索索引' }}
            </button>
            <button class="btn btn-sm" :disabled="busy === 'backup'" @click="doBackup">导出备份</button>
            <button class="btn btn-sm btn-danger" @click="wipe">清空全部数据</button>
          </div>
          <p class="small muted" style="margin: 8px 0 0">
            AI 问答总答「暂无资料」时先点「重建检索索引」：它会按当前分词规则重新生成全部会话的词条（标题 + 首问 + 前 6 条消息前 200 字）。
          </p>
          <div v-if="backup" class="small muted" style="margin-top: 8px">
            最近备份：{{ backup.filePath }} · {{ bytes(backup.bytes) }} · {{ backup.conversations }} 条
          </div>
        </div>
        <EmptyState v-else icon="◌" text="无法读取存储估算" />
      </div>

      <div class="card section">
        <div class="card-title">
          <h2>诊断</h2>
          <span class="small muted">诊断包含设置与 Key 掩码，不含明文 Key</span>
        </div>
        <div class="row">
          <button class="btn" :disabled="busy === 'diag'" @click="downloadDiagnostics">下载诊断包</button>
          <button class="btn" :disabled="busy === 'probe'" @click="downloadPageProbe">导出页面快照</button>
          <button class="btn" @click="reloadAdapters">重载适配器</button>
          <span v-if="s" class="small muted">库版本 v{{ s?.schemaVersion }} · 更新于 {{ dateTimeMinute(new Date().toISOString()) }}</span>
        </div>
        <p class="small muted" style="margin: 8px 0 0">
          采集结果「不全 / 0 条」时点「导出页面快照」：会把当前打开的站点页面解析成 JSON（每条消息只留前 60 字），
          含选择器命中数、解析出的轮数、侧边栏认出的会话和页面里的 data-* 标记，用于定位是改版还是懒加载。
        </p>
      </div>
    </template>
  </div>
</template>

<style scoped>
.scheme-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 0;
  border-bottom: 1px solid var(--border);
}
.scheme-row:last-child {
  border-bottom: none;
}
.bold {
  font-weight: 600;
}
.provider {
  border: 1px solid var(--border);
  border-radius: 9px;
  padding: 9px 11px;
}
.ok-text {
  color: var(--ok);
}
textarea {
  resize: vertical;
}
</style>
