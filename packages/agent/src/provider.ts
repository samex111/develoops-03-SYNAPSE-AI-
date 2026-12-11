/**
 * AiSdkProvider - the AI SDK v7 adapter for our `AiProvider` interface (ported from Aceraa
 * `packages/agent/src/provider.ts`; PDF page rendering removed).
 *
 * Wraps `generateText`/`streamText` so structured calls and the planner loop reach Nebius
 * through one provider with rate limiting, retries and cost. Model resolution is injected;
 * nothing here touches the network except via the injected `LanguageModel`.
 *
 * `stream()` yields reasoning deltas as well as text, so the chat can show a "Thought" row.
 */

import {
  generateText,
  NoObjectGeneratedError,
  streamText,
  type ContentPart,
  type ToolSet,
  type LanguageModel,
  type ModelMessage,
  Output,
  jsonSchema,
  tool,
  type JSONSchema7,
} from 'ai';
import {
  type AiMessage,
  type AiProvider,
  type CompletionRequest,
  type CompletionResult,
  type ContentBlock,
  type StopReason,
  type StreamEvent,
  type ToolSpec,
} from './types';
import { estimateCostUsd, parseModelRef, type ModelSpec } from './models';
import { type RateLimiter, type Clock, type LatencyProfile, executeWithRateLimit, realClock, timeoutsForProfile, isRateLimitError, retryAfterMs } from './limiter';

export interface AiSdkProviderDeps {
  /** Resolves the `LanguageModel` to use for a request. */
  resolveModel(req: CompletionRequest): LanguageModel;
  /** Looks up the capability spec for a model ref (image vs PDF decisions). Optional in tests. */
  modelSpec?: (ref: string) => ModelSpec;
  /** Rate limiter, wired into `complete()`/`stream()` (429 retry). */
  limiter?: RateLimiter;
  /** Inject clock/sleep so 429 backoff is deterministic in tests (defaults to real timers). */
  clock?: Clock;
  sleep?: (ms: number) => Promise<void>;
  /** "slow" gives longer step/first-token deadlines (development). */
  latencyProfile?: LatencyProfile;
  /** Attempts per call on 429/5xx, including the first. 1 = fail fast so the caller can switch models. Default 5. */
  rateLimitMaxAttempts?: number;
  /** Overrides the latency profile's per-call step deadline (ms), e.g. for long structured builds on a slow gateway. */
  stepTimeoutMs?: number;
}

/** Server-side adapter: one provider for Nebius and any later gateway. */
export class AiSdkProvider implements AiProvider {
  readonly name = 'sto-ai-sdk';
  private readonly resolveModel: (req: CompletionRequest) => LanguageModel;
  private readonly modelSpec?: (ref: string) => ModelSpec;
  private readonly limiter?: RateLimiter;
  private readonly clock: Clock;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly timeouts: ReturnType<typeof timeoutsForProfile>;
  private readonly rateLimitMaxAttempts?: number;

  constructor(deps: AiSdkProviderDeps) {
    this.resolveModel = deps.resolveModel;
    this.modelSpec = deps.modelSpec;
    this.limiter = deps.limiter;
    this.clock = deps.clock ?? realClock;
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    const profile = timeoutsForProfile(deps.latencyProfile ?? 'slow');
    this.timeouts = deps.stepTimeoutMs ? { ...profile, stepTimeoutMs: deps.stepTimeoutMs } : profile;
    this.rateLimitMaxAttempts = deps.rateLimitMaxAttempts;
  }

  /**
   * Deadlines for one request. A model on this PC (gateway "ollama") is far slower than a hosted one,
   * so it gets its own, set by OLLAMA_STEP_TIMEOUT_MS / OLLAMA_FIRST_TOKEN_TIMEOUT_MS (default 5 / 4 minutes).
   */
  private timeoutsFor(req: CompletionRequest): ReturnType<typeof timeoutsForProfile> {
    if (!req.model.startsWith('ollama:')) return this.timeouts;
    const ms = (name: string, fallback: number) => (Number(process.env[name]) > 0 ? Number(process.env[name]) : fallback);
    return { stepTimeoutMs: ms('OLLAMA_STEP_TIMEOUT_MS', 300_000), firstTokenTimeoutMs: ms('OLLAMA_FIRST_TOKEN_TIMEOUT_MS', 240_000) };
  }

  /** Runs `fn` with the rate limiter (429 retry) when one is configured, otherwise directly. */
  private async withLimiter<T>(req: CompletionRequest, fn: () => Promise<T>): Promise<T> {
    if (!this.limiter) return fn();
    return executeWithRateLimit({
      gateway: parseModelRef(req.model).gateway,
      limiter: this.limiter,
      clock: this.clock,
      sleep: this.sleep,
      signal: req.signal,
      maxAttempts: this.rateLimitMaxAttempts,
      fn,
    });
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const model = this.resolveModel(req);
    const messages = await toModelMessages(req.messages, req.model, this.modelSpec);
    const abort = createAbortScope(req.signal, this.timeoutsFor(req).stepTimeoutMs);
    try {
      let result: Awaited<ReturnType<typeof generateText>>;
      try {
        result = await this.withLimiter(req, () =>
          generateText({
            model,
            system: req.system,
            messages,
            maxOutputTokens: req.maxTokens,
            reasoning: sdkReasoning(req.effort),
            tools: req.tools ? sdkTools(req.tools) : undefined,
            output: structuredOutput(req.jsonSchema),
            abortSignal: abort.signal,
            maxRetries: 0,
          }),
        );
      } catch (err) {
        // Unparseable JSON: hand back the raw text so the caller's contract check can report the
        // problem to the model and retry, instead of failing the whole call.
        if (NoObjectGeneratedError.isInstance(err) && err.text !== undefined) {
          return {
            content: [{ type: 'text', text: err.text }],
            stopReason: mapStopReason(err.finishReason ?? 'other'),
            model: req.model,
            usage: { tokensIn: err.usage?.inputTokens ?? 0, tokensOut: err.usage?.outputTokens ?? 0 },
            costUsd: estimateCostUsd(req.model, err.usage?.inputTokens ?? 0, err.usage?.outputTokens ?? 0),
          };
        }
        throw err;
      }

      return {
        content: mapContent(result.content),
        stopReason: mapStopReason(result.finishReason),
        model: req.model,
        usage: {
          tokensIn: result.usage.inputTokens ?? 0,
          tokensOut: result.usage.outputTokens ?? 0,
        },
        costUsd: callCostUsd(result.providerMetadata, req.model, result.usage.inputTokens ?? 0, result.usage.outputTokens ?? 0),
      };
    } finally {
      abort.dispose();
    }
  }

  async *stream(req: CompletionRequest): AsyncIterable<StreamEvent> {
    const model = this.resolveModel(req);
    const messages = await toModelMessages(req.messages, req.model, this.modelSpec);
    // Only needed with a limiter; tests and the fake path use refs that are not "gateway:modelId".
    const gateway = this.limiter ? parseModelRef(req.model).gateway : '';
    // The SDK's own retries would bypass the shared rate limiter, so retry here before any text.
    const maxAttempts = this.limiter ? 5 : 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (this.limiter) {
        await this.limiter.acquire(gateway, this.sleep, req.signal);
      }
      const abort = createAbortScope(req.signal, this.timeoutsFor(req).stepTimeoutMs);
      let receivedText = false;
      let firstTextTimer: NodeJS.Timeout | undefined;
      // The SDK reports a failed stream (a 429, a 5xx, a gateway error) through onError and then ends
      // textStream quietly; awaiting the results only says "No output generated". Keep the real error
      // so it can be retried (rate limits) or reported as it is.
      let streamError: unknown;
      try {
        const stream = await streamText({
          model,
          system: req.system,
          messages,
          maxOutputTokens: req.maxTokens,
          reasoning: sdkReasoning(req.effort),
          tools: req.tools ? sdkTools(req.tools) : undefined,
          output: structuredOutput(req.jsonSchema),
          abortSignal: abort.signal,
          maxRetries: 0,
          onError: ({ error }) => {
            streamError ??= error;
          },
        });
        // Prevent unhandled promise rejections on background promises if the stream fails early.
        Promise.resolve(stream.content).catch(() => {});
        Promise.resolve(stream.finishReason).catch(() => {});
        Promise.resolve(stream.usage).catch(() => {});
        Promise.resolve(stream.finalStep).catch(() => {});

        firstTextTimer = setTimeout(() => {
          if (!receivedText) abort.abort(new Error('AI model did not produce its first text before the deadline'));
        }, this.timeoutsFor(req).firstTokenTimeoutMs);
        firstTextTimer.unref();

        // Yield text and reasoning deltas as they arrive. Reasoning counts as output: the model is
        // alive, and the user has seen it, so it also stops the first-token timer and any retry.
        for await (const part of stream.fullStream) {
          if (part.type !== 'text-delta' && part.type !== 'reasoning-delta') continue;
          if (!part.text) continue;
          if (!receivedText) {
            receivedText = true;
            if (firstTextTimer) clearTimeout(firstTextTimer);
          }
          yield part.type === 'text-delta' ? { type: 'text', text: part.text } : { type: 'reasoning', text: part.text };
        }

        if (streamError !== undefined) throw streamError;
        // Build the final result the same way `complete()` does.
        const [content, finishReason, usage, finalStep] = await Promise.all([
          stream.content,
          stream.finishReason,
          stream.usage,
          stream.finalStep,
        ]);

        yield {
          type: 'done',
          result: {
            content: mapContent(content),
            stopReason: mapStopReason(finishReason),
            model: req.model,
            usage: {
              tokensIn: usage.inputTokens ?? 0,
              tokensOut: usage.outputTokens ?? 0,
            },
            costUsd: callCostUsd(finalStep.providerMetadata, req.model, usage.inputTokens ?? 0, usage.outputTokens ?? 0),
          },
        };
        return;
      } catch (caught) {
        const error = streamError ?? caught;
        // After the first delta the user has seen output, so a retry would duplicate it.
        if (req.signal?.aborted || receivedText || !isRateLimitError(error) || attempt === maxAttempts) throw error;
        const retryAfter = retryAfterMs(error, this.clock.now());
        const backoff = Math.min(1000 * 2 ** (attempt - 1), 30_000);
        await this.sleep(Math.max(0, retryAfter ?? backoff));
      } finally {
        if (firstTextTimer) clearTimeout(firstTextTimer);
        abort.dispose();
      }
    }
    throw new Error('AI stream retries exhausted');
  }
}

interface AbortScope {
  signal: AbortSignal;
  abort(reason?: unknown): void;
  dispose(): void;
}

/** Combines caller cancellation with a bounded AI model-step deadline. */
function createAbortScope(parent: AbortSignal | undefined, timeoutMs: number): AbortScope {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(parent?.reason);
  if (parent?.aborted) onParentAbort();
  else parent?.addEventListener('abort', onParentAbort, { once: true });
  const timer = setTimeout(() => controller.abort(new Error(`AI model step exceeded ${timeoutMs} ms`)), timeoutMs);
  timer.unref();
  return {
    signal: controller.signal,
    abort: (reason) => controller.abort(reason),
    dispose: () => {
      clearTimeout(timer);
      parent?.removeEventListener('abort', onParentAbort);
    },
  };
}

/** Maps our `AiMessage[]` to the SDK's `ModelMessage[]`. */
async function toModelMessages(
  messages: AiMessage[],
  modelRef: string,
  modelSpec?: (ref: string) => ModelSpec,
): Promise<ModelMessage[]> {
  const toolNameById = new Map<string, string>();
  const result: ModelMessage[] = [];
  for (const m of messages) {
    if (m.role === 'assistant') {
      const parts: Array<
        | { type: 'text'; text: string }
        | { type: 'tool-call'; toolCallId: string; toolName: string; input: unknown }
      > = [];
      if (typeof m.content === 'string') {
        parts.push({ type: 'text', text: m.content });
      } else {
        for (const block of m.content) {
          if (block.type === 'text') {
            parts.push({ type: 'text', text: block.text });
          } else if (block.type === 'tool_use') {
            toolNameById.set(block.id, block.name);
            parts.push({
              type: 'tool-call',
              toolCallId: block.id,
              toolName: block.name,
              input: block.input,
            });
          } else if (block.type === 'opaque') {
            // Opaque provider-specific blocks are skipped when sending.
            continue;
          } else {
            throw new Error(
              `AiSdkProvider: "${block.type}" assistant blocks are not supported yet`,
            );
          }
        }
      }
      result.push({ role: 'assistant', content: parts } as ModelMessage);
    } else {
      // user message: text and attachments stay a user message; tool_result blocks become a `tool` message
      const parts: Array<
        | { type: 'text'; text: string }
        | { type: 'image'; image: string | Uint8Array; mediaType: string }
        | { type: 'file'; data: string | Uint8Array; mediaType: string }
      > = [];
      const toolResults: Array<{
        type: 'tool-result';
        toolCallId: string;
        toolName: string;
        output: { type: 'text'; value: string } | { type: 'error-text'; value: string };
      }> = [];
      if (typeof m.content === 'string') {
        parts.push({ type: 'text', text: m.content });
      } else {
        for (const block of m.content) {
          if (block.type === 'text') {
            parts.push({ type: 'text', text: block.text });
          } else if (block.type === 'image') {
            parts.push({ type: 'image', image: block.data, mediaType: block.mediaType });
          } else if (block.type === 'pdf') {
            const supportsPdf = modelSpec?.(modelRef)?.inputs.includes('pdf') ?? false;
            if (!supportsPdf) throw new Error(`AiSdkProvider: model "${modelRef}" does not accept PDF input`);
            parts.push({ type: 'file', data: block.data, mediaType: 'application/pdf' });
          } else if (block.type === 'tool_result') {
            const toolName = toolNameById.get(block.toolUseId) ?? block.toolUseId;
            toolResults.push({
              type: 'tool-result',
              toolCallId: block.toolUseId,
              toolName,
              output: block.isError
                ? { type: 'error-text', value: block.content }
                : { type: 'text', value: block.content },
            });
          } else if (block.type === 'opaque') {
            continue;
          } else {
            throw new Error(
              `AiSdkProvider: "${block.type}" user blocks are not supported yet`,
            );
          }
        }
      }
      if (parts.length) {
        result.push({ role: 'user', content: parts } as ModelMessage);
      }
      if (toolResults.length) {
        result.push({ role: 'tool', content: toolResults } as ModelMessage);
      }
    }
  }
  return result;
}

/** Maps our `ToolSpec[]` to the SDK's `ToolSet` (keyed by tool name, no `execute`). */
function sdkTools(tools: ToolSpec[]): ToolSet {
  return Object.fromEntries(
    tools.map((spec) => [
      spec.name,
      tool({ description: spec.description, inputSchema: jsonSchema(spec.inputSchema) }),
    ]),
  ) as ToolSet;
}

/** Maps SDK `ContentPart[]` to our `ContentBlock[]`. */
function mapContent(parts: ContentPart<ToolSet>[]): ContentBlock[] {
  const blocks: ContentBlock[] = [];
  for (const part of parts) {
    if (part.type === 'text') {
      blocks.push({ type: 'text', text: part.text });
    } else if (part.type === 'tool-call') {
      blocks.push({
        type: 'tool_use',
        id: part.toolCallId,
        name: part.toolName,
        input: part.input,
      });
    } else if (part.type === 'reasoning') {
      blocks.push({ type: 'opaque', provider: 'sto-ai-sdk', raw: part });
    } else {
      // tool-result / file / source parts we do not interpret yet.
      blocks.push({ type: 'opaque', provider: 'sto-ai-sdk', raw: part });
    }
  }
  return blocks;
}

function mapStopReason(reason: 'stop' | 'length' | 'content-filter' | 'tool-calls' | 'error' | 'interrupted' | 'other'): StopReason {
  switch (reason) {
    case 'stop':
      return 'end_turn';
    case 'tool-calls':
      return 'tool_use';
    case 'length':
      return 'max_tokens';
    case 'content-filter':
      return 'refusal';
    default:
      return 'other';
  }
}

/**
 * The SDK output spec for a JSON reply. `Output.json()` takes no schema (it only asks for "some
 * JSON" and sends `response_format: json_object`), so passing the schema there silently dropped
 * it and models guessed field names. `Output.object` sends `json_schema` on models whose gateway
 * supports it (registry `json: true`); others still get JSON mode. `jsonSchema()` does not
 * validate, so a mismatched reply still reaches the caller's Zod check and its repair retry.
 */
function structuredOutput(schema: CompletionRequest['jsonSchema']) {
  return schema ? Output.object({ schema: jsonSchema<unknown>(schema as JSONSchema7) }) : undefined;
}

/**
 * The call's cost: a gateway-reported cost (`providerMetadata.<gateway>.usage.cost`) when present,
 * otherwise an estimate from the registry price (Nebius reports tokens but no cost).
 */
export function callCostUsd(providerMetadata: unknown, ref: string, tokensIn: number, tokensOut: number): number | null {
  const reported = Object.values((providerMetadata ?? {}) as Record<string, { usage?: { cost?: number } } | undefined>).find(m => typeof m?.usage?.cost === 'number');
  return reported?.usage?.cost ?? estimateCostUsd(ref, tokensIn, tokensOut);
}

/**
 * The request's reasoning effort as the SDK call option; the gateway maps it (Nebius:
 * `reasoning_effort`). Unset leaves the model's own default. `'max'` becomes `'xhigh'`.
 */
function sdkReasoning(effort: CompletionRequest['effort']): 'none' | 'low' | 'medium' | 'high' | 'xhigh' | undefined {
  if (!effort) return undefined;
  return effort === 'max' ? 'xhigh' : effort;
}
