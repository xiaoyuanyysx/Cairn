/**
 * L3 · 单例 AiClient（BG 内部使用）
 */
import { AiRouter } from '@/utils/ai/router';
import { getApiKey, getSettings } from '@/utils/settings/store';

export const aiRouter = new AiRouter({
  getSettings,
  getApiKey,
});
