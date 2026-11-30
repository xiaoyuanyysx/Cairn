/**
 * L1 · AI 抽象（INTERFACES §6.2 / §7）
 */
import type { ProviderConfig } from '@/utils/shared/types';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatRequest {
  /** 原始 model id，如 'deepseek-chat' */
  model: string;
  messages: ChatMessage[];
  /** 默认 0.2；分类任务 0 */
  temperature?: number;
  /** 默认 2048 */
  maxTokens?: number;
  /** 要求 JSON 输出（各家实现方式不同） */
  json?: boolean;
}

export interface ChatResponse {
  text: string;
  model: string;
  usage: { in: number; out: number };
  latencyMs: number;
  finishReason?: 'stop' | 'length' | 'content_filter' | 'unknown';
}

export interface ProviderCallContext {
  apiKey?: string;
  baseUrl: string;
  timeoutMs: number;
  signal?: AbortSignal;
  /** provider 是否支持 response_format: json_object */
  jsonMode?: boolean;
}

export interface Provider {
  readonly kind: ProviderConfig['kind'];
  chat(req: ChatRequest, ctx: ProviderCallContext): Promise<ChatResponse>;
}

export interface AiClient {
  chat(req: ChatRequest, opts?: { tier?: 'default' | 'cheap'; signal?: AbortSignal }): Promise<ChatResponse>;
}
