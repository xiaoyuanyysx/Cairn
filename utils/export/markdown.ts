/**
 * L2 · Markdown 渲染（INTERFACES §8.2）
 * 纯函数：输入会话 + 消息 + 附件 + 分类，输出文件内容。
 */
import type { Attachment, CategoryRef, Conversation, Message } from '@/utils/shared/types';
import { siteDisplayName } from '@/utils/shared/constants';
import { dateTimeMinute, isoNow, toDateOnly } from '@/utils/shared/util';
import { extOfName, withExtension } from '@/utils/adapters/naming';

export interface RenderInput {
  conv: Conversation;
  messages: Message[];
  attachments: Attachment[];
  categories: CategoryRef[];
  accountName?: string;
  exportedAt?: string;
  tags?: string[];
}

/* ──────────────────────────── YAML ──────────────────────────── */

const YAML_SPECIAL_START = /^[-?:,[\]{}#&*!|>@`"']/;
const NEEDS_QUOTE = /: | #|^\s|\s$|^(null|true|false|~|-?\d+(\.\d+)?)$/i;

function quoteYaml(s: string): string {
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n+/g, ' ')}"`;
}

export function yamlScalar(value: string, forceQuote = false): string {
  const flat = value.replace(/\r?\n+/g, ' ').trim();
  if (forceQuote || NEEDS_QUOTE.test(flat) || YAML_SPECIAL_START.test(flat) || flat === '') {
    return quoteYaml(flat);
  }
  return flat;
}

/** 数组：元素含 ',' / ']' 或需引号时改用块格式 */
function yamlArray(key: string, values: string[]): string {
  if (!values.length) return `${key}: []`;
  const needBlock = values.some((v) => /[,\]]/.test(v) || YAML_SPECIAL_START.test(v) || NEEDS_QUOTE.test(v));
  if (!needBlock) return `${key}: [${values.map((v) => quoteYamlNeeded(v)).join(', ')}]`;
  return [`${key}:`, ...values.map((v) => `  - ${yamlScalar(v, true)}`)].join('\n');
}

function quoteYamlNeeded(v: string): string {
  return NEEDS_QUOTE.test(v) || YAML_SPECIAL_START.test(v) ? quoteYaml(v) : v.replace(/\r?\n+/g, ' ');
}

const MODEL_DISPLAY: Record<string, string> = {
  'deepseek-reasoner': 'DeepSeek R1',
  'deepseek-chat': 'DeepSeek V3',
  'gpt-4o': 'GPT-4o',
  'gpt-5': 'GPT-5',
  'claude-opus': 'Claude Opus',
  'claude-sonnet': 'Claude Sonnet',
  'claude-haiku': 'Claude Haiku',
  'gemini-2.5': 'Gemini 2.5',
  'gemini-2.0': 'Gemini 2.0',
};

function speakerOf(conv: Conversation): string {
  if (conv.model) {
    const label = MODEL_DISPLAY[conv.model];
    if (label) return label;
  }
  const site = siteDisplayName(conv.site);
  return site || '助手';
}

/* ──────────────────────────── 正文清洗 ──────────────────────────── */

/** 纯 `---` 行转义，避免被解析为分隔线破坏结构 */
export function escapeSeparatorLines(text: string): string {
  return text
    .split('\n')
    .map((line) => (line.trim() === '---' ? '\\-\\-\\-' : line))
    .join('\n');
}

/** 若代码围栏数量为奇数则补齐闭合 */
export function balanceFences(text: string): string {
  const fences = text.match(/^```/gm)?.length ?? 0;
  return fences % 2 === 1 ? `${text}\n\`\`\`` : text;
}

function cleanBody(text: string): string {
  let t = escapeSeparatorLines(text ?? '');
  t = balanceFences(t);
  return t.trim();
}

/** 附件体积展示（字节 → 人类可读） */
function humanSize(n?: number): string {
  if (!n || n <= 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/* ──────────────────────────── 渲染 ──────────────────────────── */

export function renderMarkdown(input: RenderInput): string {
  const { conv, messages, attachments, categories } = input;
  const exportedAt = input.exportedAt ?? isoNow();
  const siteName = siteDisplayName(conv.site);
  const account = input.accountName || '未知账号';
  const categoryNames = categories.filter((c) => c.id !== '').map((c) => c.name);

  const front: string[] = [
    '---',
    `site: ${yamlScalar(conv.site)}`,
    `site_name: ${yamlScalar(siteName)}`,
    `account: ${yamlScalar(account)}`,
    `remote_id: ${yamlScalar(conv.remoteId)}`,
    `title: ${yamlScalar(conv.title)}`,
    `url: ${yamlScalar(conv.url)}`,
    ...(conv.model ? [`model: ${yamlScalar(conv.model)}`] : []),
    ...(conv.createdAt ? [`created_at: ${yamlScalar(conv.createdAt)}`] : []),
    `last_message_at: ${yamlScalar(toDateOnly(conv.lastMessageAt) || toDateOnly(conv.capturedAt))}`,
    `message_count: ${conv.messageCount}`,
    `char_count: ${conv.charCount}`,
    yamlArray('categories', categoryNames),
    yamlArray('tags', input.tags ?? []),
    `exported_at: ${yamlScalar(exportedAt)}`,
    `adapter_version: ${conv.adapterVersion}`,
    ...(conv.snapshot ? ['snapshot: true'] : []),
    ...(conv.recovered ? ['recovered: true'] : []),
    '---',
    '',
  ];

  const summaryLine =
    `> **平台**：${siteName} ｜ **账号**：${account} ｜ **最后对话**：${toDateOnly(conv.lastMessageAt) || '未知'}` +
    ` ｜ **消息**：${conv.messageCount} 条 ｜ **分类**：${categoryNames.length ? categoryNames.join(' / ') : '未分配'}`;

  const body: string[] = [`# ${conv.title}`, '', summaryLine, ''];
  if (conv.snapshot) {
    body.push(
      '> ⚠️ **页面文本快照**：这次没有解析出结构化对话（站点可能改版），已保底保存页面全文。' +
        '内容不分提问/回答，也不含思考过程与附件；修好适配器后重新采集即可恢复。',
      '',
    );
  } else if (conv.recovered) {
    body.push(
      '> ⚠️ **降级解析**：站点结构对不上适配器（可能已改版），这次按页面上的同级块自动切分。' +
        '轮次顺序可靠，但「我 / AI」的角色可能是按交替猜的，思考和附件可能缺失；修好适配器后重新采集即可恢复。',
      '',
    );
  }
  body.push('---', '');

  if (!messages.length) {
    body.push('> 该会话未解析到消息，可能为站点改版或页面未加载完成。', '');
    return front.join('\n') + body.join('\n');
  }

  const byMessage = new Map<string, Attachment[]>();
  for (const a of attachments) {
    const list = byMessage.get(a.messageId) ?? [];
    list.push(a);
    byMessage.set(a.messageId, list);
  }

  const assistantLabel = speakerOf(conv);
  let qIndex = 0;
  let currentQ = 0;
  /** 已经输出过的附件，避免重复/漏掉（messageId 对不上时最后兜底） */
  const rendered = new Set<string>();
  const filesOf = (messageId: string): Attachment[] =>
    (byMessage.get(messageId) ?? []).filter((f) => !rendered.has(f.id));

  /**
   * 附件块。跟着**所属的那条消息**走，不再统一挪到该轮助手消息末尾 ——
   * 用户只发一张图时正文是空的，附件再挪到对面去，读的人只会看到「我：（空）」。
   */
  const pushFiles = (files: Attachment[], bodyText = '') => {
    if (!files.length) return;
    // 正文里已经内联过的图片（采集时把 img 转成了 markdown 图片）不再重复
    const inline = new Set<string>();
    for (const m of bodyText.matchAll(/!\[[^\]]*\]\((\S+?)(?:\s+"[^"]*")?\)/g)) if (m[1]) inline.add(m[1]);

    const rest = files.filter((f) => !(f.sourceUrl && inline.has(f.sourceUrl)));
    if (!rest.length) {
      for (const f of files) rendered.add(f.id);
      return;
    }

    body.push('**附件**');
    body.push('');
    for (const f of rest) {
      rendered.add(f.id);
      // 名字尽量带扩展名：「项目分享.docx」比「项目分享」有用得多，
      // 采集时没拿到格式的（老记录、blob 链接）就按 mime 补一次。
      const name = withExtension(f.name, f.mime, f.sourceUrl) || f.name;
      const ext = extOfName(name);
      // 展示「DOCX · 2.01 MB」而不是「application/vnd.openxml… · 2.01 MB」
      const meta = [ext ? ext.toUpperCase() : f.mime, humanSize(f.size)].filter(Boolean).join(' · ');
      if (/^image\//i.test(f.mime) && f.sourceUrl && /^https?:/i.test(f.sourceUrl)) {
        // 图片直接渲染出来：空白是「附件在，但你不知道那是什么」
        body.push(`![${name}](${f.sourceUrl})`);
        body.push('');
        body.push(`\`${name}\`（${meta}）`);
      } else if (f.sourceUrl) {
        body.push(`- [${name}](${f.sourceUrl})（${meta}）`);
      } else {
        body.push(`- \`${name}\`（${meta}）`);
      }
    }
    body.push('');
  };

  for (const m of messages) {
    if (m.role === 'user') {
      qIndex += 1;
      currentQ = qIndex;
      const when = dateTimeMinute(m.createdAt);
      body.push(when ? `### Q${currentQ} · ${when}` : `### Q${currentQ}`);
      body.push('');
      body.push('**我**');
      body.push('');
      const mine = filesOf(m.id);
      const text = cleanBody(m.content);
      // 只有一张图时正文本来就是空的：别再写「（空）」，让附件块自己说话
      body.push(text || (mine.length ? '' : '（空）'));
      body.push('');
      pushFiles(mine, text);
      continue;
    }

    // 助手消息：没有前置 user 时补一个空标题，保证结构完整
    if (currentQ === 0) {
      currentQ = 1;
      qIndex = 1;
      const when = dateTimeMinute(m.createdAt);
      body.push(when ? `### Q${currentQ} · ${when}` : `### Q${currentQ}`);
      body.push('');
    }

    body.push(`**${assistantLabel}**`);
    body.push('');

    if (m.thinking && m.thinking.trim()) {
      body.push('<details>');
      body.push('<summary>思考过程（点击展开）</summary>');
      body.push('');
      body.push(cleanBody(m.thinking));
      body.push('');
      body.push('</details>');
      body.push('');
    }

    const mineAssistant = filesOf(m.id);
    const textAssistant = cleanBody(m.content);
    body.push(textAssistant || (mineAssistant.length ? '' : '（空）'));
    body.push('');

    pushFiles(mineAssistant, textAssistant);

    body.push('---');
    body.push('');
  }

  // 兜底：messageId 对不上任何消息（复采后条数变了）时，附件也不能凭空消失
  pushFiles(
    attachments.filter((f) => !rendered.has(f.id)),
    messages.map((m) => m.content).join('\n'),
  );

  // 会话以 user 结尾时补一条分隔线，保证首尾各一条
  const lastNonEmpty = [...body].reverse().find((l) => l.trim() !== '');
  if (lastNonEmpty !== '---') body.push('---', '');

  return (front.join('\n') + body.join('\n')).replace(/\n{3,}/g, '\n\n');
}
