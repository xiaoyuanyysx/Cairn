/**
 * 分类提示词：词条「详情」要原样进词表。
 *
 * 用户写详情的目的就是让 AI 按边界判断，所以这段文字必须出现在 user prompt 里，
 * 而且不能因为分类多就被截断掉其它词条。
 */
import { describe, expect, it } from 'vitest';
import { buildClassifyPrompt } from '@/utils/ai/prompts';
import type { Category } from '@/utils/shared/types';

const cat = (name: string, note?: string): Category => ({
  id: name,
  schemeId: 's1',
  name,
  ...(note ? { note } : {}),
  color: '#5B8FF9',
  order: 0,
});

describe('buildClassifyPrompt · 词条详情', () => {
  it('带详情的词条输出「判定说明」', () => {
    const { user, system } = buildClassifyPrompt(
      [cat('工作', '项目排期、会议纪要；闲聊不收'), cat('学习', '课程笔记、论文阅读')],
      [{ convId: 'c1', title: '周会纪要' }],
    );
    expect(user).toContain('工作 — 判定说明：项目排期、会议纪要；闲聊不收');
    expect(user).toContain('学习 — 判定说明：课程笔记、论文阅读');
    expect(user).toContain('id=c1');
    expect(system).toContain('判定说明');
  });

  it('没有详情的词条只输出名字，不出现空说明', () => {
    const { user } = buildClassifyPrompt([cat('未分类池')], []);
    expect(user).toContain('- 未分类池');
    expect(user).not.toContain('判定说明：\n');
  });
});
