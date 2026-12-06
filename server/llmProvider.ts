import {
  GoogleGenAI,
  ThinkingLevel,
  Type,
  type Content,
  type FunctionDeclaration,
  type Schema,
} from '@google/genai';
import {
  getGeminiModel,
  getNvidiaApiBaseUrl,
  getNvidiaModel,
  usesThinkingLevel,
} from './config.ts';
import type { ToolDescriptor } from './types.ts';

export type LlmProvider = 'gemini' | 'nvidia';

export interface LlmKeyOverrides {
  apiKey?: string;
  geminiApiKey?: string;
  nvidiaApiKey?: string;
}

export interface ResolvedLlmTarget {
  provider: LlmProvider;
  apiKey: string;
  model: string;
  baseUrl?: string;
}

export interface LlmToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface LlmToolResponse {
  id: string;
  name: string;
  response: Record<string, unknown>;
}

export interface LlmMessage {
  role: 'user' | 'assistant';
  text?: string;
  toolCalls?: LlmToolCall[];
  toolResponses?: LlmToolResponse[];
  rawGeminiContent?: Content;
}

export interface LlmUsage {
  promptTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface LlmToolTurnResult {
  text: string;
  toolCalls: LlmToolCall[];
  usage: LlmUsage;
  rawGeminiContent?: Content;
}

function cleanKey(raw: string | undefined, placeholder: string): string | undefined {
  const trimmed = (raw ?? '').trim();
  if (!trimmed || trimmed === placeholder) return undefined;
  return trimmed;
}

function isNvidiaKey(key: string): boolean {
  return key.startsWith('nvapi-');
}

export function getEnvLlmStatus(): {
  geminiConfigured: boolean;
  nvidiaConfigured: boolean;
} {
  return {
    geminiConfigured: Boolean(cleanKey(process.env.GEMINI_API_KEY, 'MY_GEMINI_API_KEY')),
    nvidiaConfigured: Boolean(cleanKey(process.env.NVIDIA_API_KEY, 'MY_NVIDIA_API_KEY')),
  };
}

export function resolveLlmTarget(overrides?: LlmKeyOverrides): ResolvedLlmTarget {
  const explicitNvidia = cleanKey(overrides?.nvidiaApiKey, 'MY_NVIDIA_API_KEY');
  const explicitGemini = cleanKey(overrides?.geminiApiKey ?? overrides?.apiKey, 'MY_GEMINI_API_KEY');

  if (explicitNvidia) {
    return {
      provider: 'nvidia',
      apiKey: explicitNvidia,
      model: getNvidiaModel(),
      baseUrl: getNvidiaApiBaseUrl(),
    };
  }

  if (explicitGemini) {
    if (isNvidiaKey(explicitGemini)) {
      return {
        provider: 'nvidia',
        apiKey: explicitGemini,
        model: getNvidiaModel(),
        baseUrl: getNvidiaApiBaseUrl(),
      };
    }
    return {
      provider: 'gemini',
      apiKey: explicitGemini,
      model: getGeminiModel(),
    };
  }

  const envGemini = cleanKey(process.env.GEMINI_API_KEY, 'MY_GEMINI_API_KEY');
  const envNvidia = cleanKey(process.env.NVIDIA_API_KEY, 'MY_NVIDIA_API_KEY');
  const preferred = (process.env.LLM_PROVIDER ?? '').trim().toLowerCase();

  if (preferred === 'nvidia' && envNvidia) {
    return {
      provider: 'nvidia',
      apiKey: envNvidia,
      model: getNvidiaModel(),
      baseUrl: getNvidiaApiBaseUrl(),
    };
  }

  if (envGemini) {
    return {
      provider: 'gemini',
      apiKey: envGemini,
      model: getGeminiModel(),
    };
  }

  if (envNvidia) {
    return {
      provider: 'nvidia',
      apiKey: envNvidia,
      model: getNvidiaModel(),
      baseUrl: getNvidiaApiBaseUrl(),
    };
  }

  throw new Error(
    'No LLM API key configured. Enter a Gemini (AIza...) or NVIDIA (nvapi-...) key in Settings, or configure GEMINI_API_KEY / NVIDIA_API_KEY on the server.',
  );
}

export function getActiveLlmModel(overrides?: LlmKeyOverrides): string {
  try {
    return resolveLlmTarget(overrides).model;
  } catch {
    const { geminiConfigured, nvidiaConfigured } = getEnvLlmStatus();
    if (!geminiConfigured && nvidiaConfigured) {
      return getNvidiaModel();
    }
    return getGeminiModel();
  }
}

function createGeminiClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function jsonSchemaToGeminiSchema(schema: Record<string, unknown>): Schema {
  const rawType = String(schema.type ?? 'object').toLowerCase();
  const typeMap: Record<string, Type> = {
    string: Type.STRING,
    number: Type.NUMBER,
    integer: Type.INTEGER,
    boolean: Type.BOOLEAN,
    array: Type.ARRAY,
    object: Type.OBJECT,
  };
  const mappedType = typeMap[rawType] ?? Type.OBJECT;

  if (mappedType === Type.OBJECT) {
    const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
    const convertedProps: Record<string, Schema> = {};
    for (const [k, v] of Object.entries(props)) {
      convertedProps[k] = jsonSchemaToGeminiSchema(v);
    }
    const required = Array.isArray(schema.required) ? schema.required.map(String) : undefined;

    if (Object.keys(convertedProps).length === 0) {
      return {
        type: Type.OBJECT,
        properties: {
          _noop: { type: Type.STRING, description: 'Optional unused parameter' },
        },
      };
    }

    return {
      type: Type.OBJECT,
      description: typeof schema.description === 'string' ? schema.description : undefined,
      properties: convertedProps,
      required,
    };
  }

  if (mappedType === Type.ARRAY) {
    const items = (schema.items ?? { type: 'string' }) as Record<string, unknown>;
    return {
      type: Type.ARRAY,
      description: typeof schema.description === 'string' ? schema.description : undefined,
      items: jsonSchemaToGeminiSchema(items),
    };
  }

  return {
    type: mappedType,
    description: typeof schema.description === 'string' ? schema.description : undefined,
  };
}

function normalizeOpenAiParameters(schema: Record<string, unknown>): Record<string, unknown> {
  const rawType = String(schema.type ?? 'object').toLowerCase();
  if (rawType === 'object') {
    const props = (schema.properties ?? {}) as Record<string, unknown>;
    return {
      type: 'object',
      ...(typeof schema.description === 'string' ? { description: schema.description } : {}),
      properties: props,
      ...(Array.isArray(schema.required) ? { required: schema.required.map(String) } : {}),
    };
  }
  return schema;
}

function stripReasoningAndFences(raw: string): string {
  return raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

function parseJsonObjectSafe(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(stripReasoningAndFences(raw));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

interface OpenAiChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
      tool_calls?: Array<{
        id?: string;
        type?: string;
        function?: {
          name?: string;
          arguments?: string;
        };
      }>;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
  error?: {
    message?: string;
  };
}

async function postNvidiaChatCompletion(
  target: ResolvedLlmTarget,
  payload: Record<string, unknown>,
): Promise<OpenAiChatCompletionResponse> {
  const url = `${target.baseUrl ?? getNvidiaApiBaseUrl()}/chat/completions`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${target.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: target.model,
      ...payload,
    }),
  });

  const text = await res.text();
  let parsed: OpenAiChatCompletionResponse = {};
  try {
    parsed = JSON.parse(text) as OpenAiChatCompletionResponse;
  } catch {
    if (!res.ok) {
      throw new Error(`NVIDIA NIM API error (${res.status}): ${text.slice(0, 240)}`);
    }
    throw new Error('NVIDIA NIM API returned non-JSON response.');
  }

  if (!res.ok) {
    const detail = parsed.error?.message || text.slice(0, 240);
    throw new Error(`NVIDIA NIM API error (${res.status}): ${detail}`);
  }
  return parsed;
}

function toGeminiContents(messages: LlmMessage[]): Content[] {
  return messages.map((msg) => {
    if (msg.rawGeminiContent) return msg.rawGeminiContent;
    if (msg.toolResponses && msg.toolResponses.length > 0) {
      return {
        role: 'user',
        parts: msg.toolResponses.map((tr) => ({
          functionResponse: {
            id: tr.id,
            name: tr.name,
            response: tr.response,
          },
        })),
      };
    }
    if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
      return {
        role: 'model',
        parts: [
          ...(msg.text ? [{ text: msg.text }] : []),
          ...msg.toolCalls.map((tc) => ({
            functionCall: {
              id: tc.id,
              name: tc.name,
              args: tc.args,
            },
          })),
        ],
      };
    }
    return {
      role: msg.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: msg.text ?? '' }],
    };
  });
}

function toOpenAiMessages(
  systemInstruction: string,
  messages: LlmMessage[],
): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [{ role: 'system', content: systemInstruction }];
  for (const msg of messages) {
    if (msg.toolResponses && msg.toolResponses.length > 0) {
      for (const tr of msg.toolResponses) {
        out.push({
          role: 'tool',
          tool_call_id: tr.id,
          name: tr.name,
          content: JSON.stringify(tr.response),
        });
      }
      continue;
    }
    if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
      out.push({
        role: 'assistant',
        content: msg.text || null,
        tool_calls: msg.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.args ?? {}),
          },
        })),
      });
      continue;
    }
    out.push({
      role: msg.role,
      content: msg.text ?? '',
    });
  }
  return out;
}

export async function generateToolTurn(
  target: ResolvedLlmTarget,
  params: {
    systemInstruction: string;
    messages: LlmMessage[];
    tools: Array<ToolDescriptor & { descriptionPrefix?: string }>;
  },
): Promise<LlmToolTurnResult> {
  if (target.provider === 'gemini') {
    const ai = createGeminiClient(target.apiKey);
    const declarations: FunctionDeclaration[] = params.tools.map((t) => ({
      name: t.name,
      description: `${t.descriptionPrefix ? `${t.descriptionPrefix} ` : ''}${t.description}`,
      parameters: jsonSchemaToGeminiSchema(t.inputSchema),
    }));

    const response = await ai.models.generateContent({
      model: target.model,
      contents: toGeminiContents(params.messages),
      config: {
        systemInstruction: params.systemInstruction,
        tools: [{ functionDeclarations: declarations }],
        ...(usesThinkingLevel(target.model)
          ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
          : {}),
      },
    });

    const usageMeta = response.usageMetadata;
    const promptTokens = usageMeta?.promptTokenCount ?? 0;
    const outputTokens = usageMeta?.candidatesTokenCount ?? 0;
    const totalTokens = usageMeta?.totalTokenCount ?? promptTokens + outputTokens;

    const calls = (response.functionCalls ?? []).map((call, idx) => ({
      id: call.id || `call_${Date.now()}_${idx}`,
      name: call.name ?? '',
      args: (call.args ?? {}) as Record<string, unknown>,
    }));

    return {
      text: response.text?.trim() ?? '',
      toolCalls: calls,
      usage: { promptTokens, outputTokens, totalTokens },
      rawGeminiContent: response.candidates?.[0]?.content,
    };
  }

  const openAiTools = params.tools.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: `${t.descriptionPrefix ? `${t.descriptionPrefix} ` : ''}${t.description}`,
      parameters: normalizeOpenAiParameters(t.inputSchema),
    },
  }));

  const data = await postNvidiaChatCompletion(target, {
    messages: toOpenAiMessages(params.systemInstruction, params.messages),
    tools: openAiTools,
    tool_choice: 'auto',
    temperature: 0.2,
    max_tokens: 2048,
  });

  const message = data.choices?.[0]?.message;
  const text = stripReasoningAndFences(message?.content ?? '');
  const toolCalls: LlmToolCall[] = (message?.tool_calls ?? []).map((tc, idx) => ({
    id: tc.id || `nv_call_${Date.now()}_${idx}`,
    name: tc.function?.name ?? '',
    args: parseJsonObjectSafe(tc.function?.arguments),
  }));

  const promptTokens = data.usage?.prompt_tokens ?? 0;
  const outputTokens = data.usage?.completion_tokens ?? 0;
  const totalTokens = data.usage?.total_tokens ?? promptTokens + outputTokens;

  return {
    text,
    toolCalls,
    usage: { promptTokens, outputTokens, totalTokens },
  };
}

export async function generateStructuredJson<T>(
  target: ResolvedLlmTarget,
  params: {
    systemInstruction: string;
    prompt: string;
    schemaName: string;
    geminiSchema: Schema;
    jsonSchema: Record<string, unknown>;
  },
): Promise<T> {
  if (target.provider === 'gemini') {
    const ai = createGeminiClient(target.apiKey);
    const response = await ai.models.generateContent({
      model: target.model,
      contents: params.prompt,
      config: {
        systemInstruction: params.systemInstruction,
        ...(usesThinkingLevel(target.model)
          ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
          : {}),
        responseMimeType: 'application/json',
        responseSchema: params.geminiSchema,
      },
    });
    const raw = stripReasoningAndFences(response.text ?? '');
    if (!raw) {
      throw new Error('Gemini returned an empty JSON payload.');
    }
    return JSON.parse(raw) as T;
  }

  let data: OpenAiChatCompletionResponse;
  try {
    data = await postNvidiaChatCompletion(target, {
      messages: [
        { role: 'system', content: params.systemInstruction },
        { role: 'user', content: params.prompt },
      ],
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: params.schemaName,
          strict: true,
          schema: params.jsonSchema,
        },
      },
      temperature: 0.2,
      max_tokens: 4096,
    });
  } catch {
    data = await postNvidiaChatCompletion(target, {
      messages: [
        {
          role: 'system',
          content: `${params.systemInstruction}\n\nRespond ONLY with valid JSON matching this schema:\n${JSON.stringify(params.jsonSchema)}`,
        },
        { role: 'user', content: params.prompt },
      ],
      response_format: { type: 'json_object' },
      temperature: 0.2,
      max_tokens: 4096,
    });
  }

  const raw = stripReasoningAndFences(data.choices?.[0]?.message?.content ?? '');
  if (!raw) {
    throw new Error('NVIDIA Nemotron returned an empty JSON payload.');
  }
  return JSON.parse(raw) as T;
}
