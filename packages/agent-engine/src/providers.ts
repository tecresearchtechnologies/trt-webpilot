import { WebPilotError } from "@trt-services/webpilot-shared";

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ModelResponse {
  content: string;
  toolCalls: ToolCall[];
}

export interface ModelProvider {
  readonly name: string;
  chat(
    messages: ChatMessage[],
    tools?: ToolDefinition[],
    options?: { signal?: AbortSignal },
  ): Promise<ModelResponse>;
}

/** Minimal OpenAI-compatible chat completions client (works with most hosted and local servers). */
export class OpenAICompatibleProvider implements ModelProvider {
  readonly name = "openai-compatible";
  private readonly baseUrl: string;

  constructor(
    private readonly options: {
      baseUrl: string;
      apiKey?: string;
      model: string;
      timeoutMs?: number;
    },
  ) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
  }

  async chat(
    messages: ChatMessage[],
    tools?: ToolDefinition[],
    options: { signal?: AbortSignal } = {},
  ): Promise<ModelResponse> {
    const body: Record<string, unknown> = {
      model: this.options.model,
      messages: messages.map((message) => {
        if (message.role === "assistant" && message.tool_calls?.length) {
          return {
            role: "assistant",
            content: message.content ?? null,
            tool_calls: message.tool_calls.map((call) => ({
              id: call.id,
              type: "function",
              function: { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) },
            })),
          };
        }
        if (message.role === "tool") {
          return { role: "tool", tool_call_id: message.tool_call_id, content: message.content ?? "" };
        }
        return { role: message.role, content: message.content ?? "" };
      }),
      temperature: 0,
    };
    if (tools && tools.length > 0) {
      body.tools = tools.map((tool) => ({
        type: "function",
        function: { name: tool.name, description: tool.description, parameters: tool.parameters },
      }));
      body.tool_choice = "auto";
    }
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.options.apiKey) headers.authorization = `Bearer ${this.options.apiKey}`;
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: options.signal ?? AbortSignal.timeout(this.options.timeoutMs ?? 60000),
      });
    } catch (error) {
      throw new WebPilotError("MODEL_ERROR", `AI provider request failed: ${(error as Error).message}`);
    }
    if (!response.ok) {
      const text = (await response.text().catch(() => "")).slice(0, 500);
      throw new WebPilotError("MODEL_ERROR", `AI provider returned HTTP ${response.status}: ${text}`);
    }
    let payload: any;
    try {
      payload = await response.json();
    } catch (error) {
      throw new WebPilotError(
        "MODEL_ERROR",
        `AI provider returned invalid JSON: ${(error as Error).message}`,
      );
    }
    const message = payload?.choices?.[0]?.message;
    if (!message) throw new WebPilotError("MODEL_ERROR", "AI provider response did not contain a message");
    const toolCalls: ToolCall[] = [];
    for (const call of message.tool_calls ?? []) {
      const name = call?.function?.name;
      if (!name) continue;
      let args: Record<string, unknown> = {};
      const rawArgs = call.function.arguments;
      if (typeof rawArgs === "string" && rawArgs.trim()) {
        try {
          const parsed = JSON.parse(rawArgs);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) args = parsed;
        } catch {
          args = { _invalid_arguments: rawArgs };
        }
      } else if (rawArgs && typeof rawArgs === "object") {
        args = rawArgs;
      }
      toolCalls.push({ id: call.id ?? `call_${toolCalls.length}`, name, arguments: args });
    }
    return { content: typeof message.content === "string" ? message.content : "", toolCalls };
  }
}

export function createModelProvider(ai: {
  provider?: string;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
}): ModelProvider | null {
  if (!ai.baseUrl || !ai.model) return null;
  return new OpenAICompatibleProvider({ baseUrl: ai.baseUrl, apiKey: ai.apiKey, model: ai.model });
}

/** Extract JSON object from a model response that may be wrapped in code fences or prose. */
export function parseModelJson(content: string): Record<string, unknown> | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(content);
  const candidates = [fenced?.[1], content];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start === -1 || end <= start) continue;
    try {
      const parsed = JSON.parse(candidate.slice(start, end + 1));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
        return parsed as Record<string, unknown>;
    } catch {
      // try next candidate
    }
  }
  return null;
}
