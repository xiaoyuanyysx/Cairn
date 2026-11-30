import { describe, expect, it } from 'vitest';
import { evaluateRules, mergeLevel1 } from '@/utils/intent/rules';
import { judgeIntent } from '@/utils/intent/judge';
import type { RuleOptions } from '@/utils/intent/rules';

const ON: RuleOptions = { enabled: true, allowList: [] };

describe('evaluateRules（Level 0，纯同步）', () => {
  it('文档指代 + 动作 → doc_task', () => {
    const r = evaluateRules('帮我整理一下我最近的对话', ON);
    expect(r.verdict).toBe('doc_task');
    expect(r.blocked).toBe(false);
    expect(r.level).toBe(0);
    expect(r.signals.docReference).toBe(true);
    expect(r.signals.actionVerb).toBe(true);
  });

  it('能识别建议的任务类型', () => {
    expect(evaluateRules('把我的对话按主题分类', ON).suggestedTask).toBe('classify');
    expect(evaluateRules('总结一下我的聊天记录', ON).suggestedTask).toBe('summary');
    expect(evaluateRules('从对话里提取待办', ON).suggestedTask).toBe('actionItems');
  });

  it('通用知识提问 → 拦截', () => {
    const r = evaluateRules('什么是量子纠缠', ON);
    expect(r.verdict).toBe('generic_qa');
    expect(r.blocked).toBe(true);
  });

  it('白名单命中直接放行（即使像通用提问）', () => {
    const r = evaluateRules('什么是量子纠缠', { enabled: true, allowList: ['量子纠缠'] });
    expect(r.verdict).toBe('generic_qa');
    expect(r.blocked).toBe(false);
    expect(r.signals.allowListHit).toBe(true);
  });

  it('关闭意图拦截时一律不拦', () => {
    const r = evaluateRules('什么是量子纠缠', { enabled: false, allowList: [] });
    expect(r.blocked).toBe(false);
    expect(r.verdict).toBe('unknown');
  });

  it('信号不足时判 unknown 且不拦截', () => {
    const r = evaluateRules('随便说点什么吧', ON);
    expect(r.verdict).toBe('unknown');
    expect(r.blocked).toBe(false);
    expect(r.reason).toContain('规则信号不足');
  });
});

describe('mergeLevel1', () => {
  const base = evaluateRules('随便说点什么吧', ON);

  it('Level 1 判为文档任务则放行', () => {
    const r = mergeLevel1(base, 'doc_task');
    expect(r.verdict).toBe('doc_task');
    expect(r.blocked).toBe(false);
    expect(r.level).toBe(1);
  });

  it('Level 1 不可用时保守拦截 unknown', () => {
    const r = mergeLevel1(base, null);
    expect(r.blocked).toBe(true);
    expect(r.verdict).toBe('generic_qa');
  });

  it('已有明确结论时不因 Level 1 缺失而翻盘', () => {
    const doc = evaluateRules('整理我的对话', ON);
    expect(mergeLevel1(doc, null).verdict).toBe('doc_task');
  });
});

describe('judgeIntent', () => {
  it('未开启 Level 1 时不调用分类器', async () => {
    let called = 0;
    const r = await judgeIntent('随便说点什么吧', {
      enabled: true,
      level1: false,
      allowList: [],
      classify: async () => {
        called += 1;
        return 'A';
      },
    });
    expect(called).toBe(0);
    expect(r.level).toBe(0);
  });

  it('开启 Level 1 且分类器返回 A 时改判 doc_task', async () => {
    const r = await judgeIntent('随便说点什么吧', {
      enabled: true,
      level1: true,
      allowList: [],
      classify: async () => 'A',
    });
    expect(r.level).toBe(1);
    expect(r.verdict).toBe('doc_task');
    expect(r.blocked).toBe(false);
  });

  it('分类器抛错时保守拦截', async () => {
    const r = await judgeIntent('随便说点什么吧', {
      enabled: true,
      level1: true,
      allowList: [],
      classify: async () => {
        throw new Error('ollama down');
      },
    });
    expect(r.blocked).toBe(true);
  });
});
