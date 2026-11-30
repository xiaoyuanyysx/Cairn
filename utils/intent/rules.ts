/**
 * L2 · 意图规则层（ADR-09：Level 0 必须是纯同步函数）
 * 不读 DB、不发请求；输入只有 query + 设置，输出 IntentResult。
 */
import type { IntentResult } from '@/utils/shared/api-types';
import type { AiJobType } from '@/utils/shared/types';

const DOC_REFERENCE = [
  '我的',
  '我聊',
  '对话',
  '会话',
  '聊天记录',
  '历史',
  '文档',
  '记录',
  '归档',
  '本地',
  '收藏',
  '知识库',
  '笔记',
  '资料',
  '上面',
  '之前',
  '前面',
  '刚才',
  '这些',
  '那些',
];

const ACTION_VERB = [
  '整理',
  '分类',
  '归类',
  '汇总',
  '总结',
  '摘要',
  '统计',
  '查找',
  '搜索',
  '找出',
  '提取',
  '待办',
  '导出',
  '分析',
  '对比',
  '列出',
  '归纳',
  '梳理',
  '生成',
];

const TIME_SCOPE = [
  '今天',
  '昨天',
  '本周',
  '上周',
  '这周',
  '这个月',
  '上个月',
  '本月',
  '最近',
  '近',
  '今年',
  '去年',
  '几天',
  '一周',
  '一个月',
];

const TASK_COMMANDS: { pattern: RegExp; task: AiJobType }[] = [
  { pattern: /分类|归类|打标签/, task: 'classify' },
  { pattern: /总结|摘要|概括|归纳/, task: 'summary' },
  { pattern: /待办|行动项|to-?do/i, task: 'actionItems' },
];

const GENERIC_HINTS = [
  '什么是',
  '是什么',
  '什么叫',
  '啥是',
  '为什么',
  '怎么',
  '如何',
  '原理',
  '区别',
  '解释',
  '科普',
  '举例',
  '写一段',
  '写个',
  '翻译',
  '代码',
];

function has(text: string, words: string[]): boolean {
  return words.some((w) => text.includes(w));
}

export interface RuleOptions {
  enabled: boolean;
  allowList: string[];
}

/**
 * Level 0：零 token、零延迟。
 * verdict 判定顺序：白名单 → 文档任务 → 纯提问 → unknown（不拦）。
 */
export function evaluateRules(query: string, opts: RuleOptions): IntentResult {
  const q = (query ?? '').trim().toLowerCase();

  const allowListHit = opts.allowList.some((p) => p.trim() && q.includes(p.trim().toLowerCase()));
  const docReference = has(q, DOC_REFERENCE);
  const actionVerb = has(q, ACTION_VERB);
  const timeScope = has(q, TIME_SCOPE);
  const taskCommand = TASK_COMMANDS.find((t) => t.pattern.test(q))?.task;
  const genericHint = has(q, GENERIC_HINTS);

  const signals = {
    docReference,
    actionVerb,
    timeScope,
    ...(taskCommand ? { taskCommand } : {}),
    ...(allowListHit ? { allowListHit } : {}),
  };

  if (!opts.enabled) {
    return {
      verdict: 'unknown',
      level: 0,
      blocked: false,
      signals,
      reason: '意图拦截已关闭',
    };
  }

  if (allowListHit) {
    return {
      verdict: 'generic_qa',
      level: 0,
      blocked: false,
      signals,
      reason: '命中用户白名单，直接放行',
    };
  }

  // 强信号：文档指代 + 动作
  if (docReference && actionVerb) {
    return {
      verdict: 'doc_task',
      level: 0,
      blocked: false,
      signals,
      ...(taskCommand ? { suggestedTask: taskCommand } : {}),
      reason: '文档指代 + 动作动词',
    };
  }

  // 动作 + 时间范围，且没有通用知识提示 → 判定为文档任务
  if (actionVerb && timeScope && !genericHint) {
    return {
      verdict: 'doc_task',
      level: 0,
      blocked: false,
      signals,
      ...(taskCommand ? { suggestedTask: taskCommand } : {}),
      reason: '动作 + 时间范围（隐含本地数据对象）',
    };
  }

  // 明确的通用提问特征
  if (genericHint && !docReference) {
    return {
      verdict: 'generic_qa',
      level: 0,
      blocked: true,
      signals,
      reason: '通用知识提问特征',
    };
  }

  // 边界情况：交给 Level 1（若开启），否则放行
  return {
    verdict: 'unknown',
    level: 0,
    blocked: false,
    signals,
    reason: '规则信号不足',
  };
}

/** Level 1 结果合并：无法解析时保守视为纯提问（ADR-09） */
export function mergeLevel1(base: IntentResult, level1: 'doc_task' | 'generic_qa' | null): IntentResult {
  if (!level1) {
    if (base.verdict === 'unknown') {
      return { ...base, level: 1, verdict: 'generic_qa', blocked: true, reason: '本地模型不可用，保守拦截' };
    }
    return base;
  }
  if (level1 === 'doc_task') {
    return { ...base, level: 1, verdict: 'doc_task', blocked: false, reason: '本地模型判定为文档操作' };
  }
  return { ...base, level: 1, verdict: 'generic_qa', blocked: true, reason: '本地模型判定为通用提问' };
}

/** 是否需要调用 Level 1（只有边界情况才值得花一次本地推理） */
export function needsLevel1(result: IntentResult, level1Enabled: boolean): boolean {
  return level1Enabled && result.verdict === 'unknown';
}
