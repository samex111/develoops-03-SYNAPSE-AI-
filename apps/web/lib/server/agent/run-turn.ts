/**
 * The planner turn orchestrator (ported from Aceraa apps/api/src/modules/chat/tutor.ts).
 *
 * Five stages, as in Aceraa: 1. save the message pair → 2. build the model input (history,
 * summary, <ops_context>) → 3. run the agent loop, with one fallback model only before any
 * output → 4. save the reply in whatever state it reached → 5. record the run and its trace.
 *
 * Dropped from Aceraa: WhatsApp idempotency, attachments as images, guided sessions, question
 * cards. Used for chat turns and (M7) event-triggered runs, which pass `employee: null`.
 */
import "server-only";
import { buildToolSet, createPlannerAgent, modelForRole, PLANNER_DEFAULTS, PROMPTS, runAgentStream, type AgentMessage, type AgentStep, type AiProvider } from "@sto/agent";
import { conversations, eq, getDb, loadOpsData, messages, type Db } from "@sto/db";
import type { ChatEventName, MessagePart, OpsData } from "@sto/shared";
import { conflict } from "@/lib/http";
import type { SessionEmployee } from "@/lib/server/session";
import { appProvider, modelRef, resolveChatModel, type ChatModelId } from "./ai";
import { buildPlannerContext, renderPlannerContext } from "./context";
import { recordAgentRun } from "./observability";
import { listMessages, STREAM_HEARTBEAT_MS, titleFrom, touchStream, type ConversationRow, type MessageRow } from "./repository";
import { conversationSummary, HISTORY_WINDOW } from "./summary";
import { createPlannerTools } from "./tool-registry";
import { runTool, toolSpecs, type PlannerTool, type ToolContext } from "./tools";
import { failureLabel, summariseToolInput, toolErrorMessage, TurnTrace } from "./trace";

export type TurnTrigger = "chat" | "disruption.recorded" | "data.changed" | "task.blocked" | "replay";

export interface TurnInput {
  conversation: ConversationRow;
  /** The person sending the message; null for event-triggered runs (employee = system). */
  employee: SessionEmployee | null;
  content: string;
  trigger?: TurnTrigger;
  /** When the message answers a clarification card. */
  answersCardId?: string | null;
  /** The composer's model choice (default: the hosted planner model). "local" never falls back to a hosted model. */
  modelId?: ChatModelId;
  emit: (event: ChatEventName, data: unknown) => void;
  signal: AbortSignal;
  db?: Db;
  provider?: AiProvider;
  tools?: PlannerTool[];
}

export interface TurnResult {
  userMessageId: string;
  assistantMessageId: string;
  status: "complete" | "stopped" | "error";
}

/** Exactly one terminal trace event per turn, matching the saved reply status. */
const TERMINAL_EVENT = {
  complete: { kind: "turn.completed", status: "succeeded" },
  stopped: { kind: "turn.cancelled", status: "cancelled" },
  error: { kind: "turn.failed", status: "failed" },
} as const satisfies Record<TurnResult["status"], { kind: string; status: string }>;

/** Replies being written in this process, so the stop route can abort them. */
const globalForTurns = globalThis as unknown as { stoActiveTurns?: Map<string, AbortController> };
export const activeTurns = (globalForTurns.stoActiveTurns ??= new Map<string, AbortController>());

export async function runPlannerTurn(input: TurnInput): Promise<TurnResult> {
  const { conversation, employee, emit } = input;
  const db = input.db ?? (await getDb());
  const provider = input.provider ?? appProvider();
  const tools = input.tools ?? createPlannerTools();
  const trigger = input.trigger ?? "chat";
  const isEvent = trigger !== "chat";
  const content = isEvent && !/^\[event\]/i.test(input.content) ? `[event] ${input.content}` : input.content;

  const storedHistory = await listMessages(db, conversation.id);
  if (input.answersCardId) {
    const asked = storedHistory.some(m => m.role === "assistant" && (m.parts as MessagePart[]).some(p => p.type === "clarification" && p.cardId === input.answersCardId));
    const answered = storedHistory.some(m => (m.parts as MessagePart[]).some(p => p.type === "clarification_response" && p.cardId === input.answersCardId));
    if (!asked || answered) throw conflict("This question is no longer open or was already answered.");
  }

  const isLocal = input.modelId === "local";
  let agentModel = isLocal ? resolveChatModel("local") : modelRef("agent");
  if (!agentModel) throw new Error(isLocal ? "AI_MODEL_LOCAL is not set (see .env.example)." : "AI_MODEL_AGENT is not set (see .env.example).");

  // 1. Save the pair.
  const { userMsg, assistantMsg } = await db.transaction(async tx => {
    const [userMsg] = await tx
      .insert(messages)
      .values({
        conversationId: conversation.id,
        role: isEvent ? "system" : "user",
        content,
        parts: isEvent
          ? [{ type: "event", kind: trigger, text: content.replace(/^\[event\]\s*/i, "") }]
          : input.answersCardId ? [{ type: "clarification_response", cardId: input.answersCardId, value: content }] : [],
      })
      .returning();
    const [assistantMsg] = await tx
      .insert(messages)
      .values({ conversationId: conversation.id, role: "assistant", status: "streaming", model: agentModel, parts: [], heartbeatAt: new Date() })
      .returning();
    await tx
      .update(conversations)
      .set({ updatedAt: new Date(), ...(conversation.title ? {} : { title: titleFrom(content) }) })
      .where(eq(conversations.id, conversation.id));
    return { userMsg: userMsg!, assistantMsg: assistantMsg! };
  });
  const controller = new AbortController();
  const onOuterAbort = () => controller.abort(input.signal.reason);
  if (input.signal.aborted) controller.abort(input.signal.reason);
  else input.signal.addEventListener("abort", onOuterAbort, { once: true });
  const signal = controller.signal;
  activeTurns.set(assistantMsg.id, controller);
  const heartbeat = setInterval(() => void touchStream(db, assistantMsg.id).catch(() => undefined), STREAM_HEARTBEAT_MS);
  emit("message.start", { messageId: assistantMsg.id, userMessageId: userMsg.id, conversationId: conversation.id });

  const parts: MessagePart[] = [];
  let text = "";
  let firstTextMs: number | null = null;
  let tokensIn = 0;
  let tokensOut = 0;
  let costUsd: number | null = null;
  const steps: AgentStep[] = [];
  const started = Date.now();
  let status: TurnResult["status"] = "complete";
  let failure: string | null = null;
  let toolExecutions = 0;
  let dataVersion = 0;
  const trace = new TurnTrace(started);
  let currentStep = 0;
  let stepStartedAt = started;
  trace.add("turn.accepted", "succeeded", { detail: { trigger, agentModel, answersCard: Boolean(input.answersCardId) } });

  try {
    // 2. Build the model input: prior turns as text, then this turn with the ops context.
    let dataCache: Promise<OpsData> | null = null;
    const data = () => (dataCache ??= loadOpsData(db));
    const ops = await data();
    dataVersion = ops.settings.dataVersion;
    const history = storedHistory;
    const summary = await conversationSummary(
      { db, provider, fastModel: isLocal ? agentModel : modelRef("fast"), employeeId: employee?.id ?? null },
      conversation,
      history.map(m => ({ role: m.role, content: m.content })),
      signal,
    );
    const ctx = await buildPlannerContext(db, ops, employee, conversation);
    const modelMessages: AgentMessage[] = historyToMessages(history.slice(-HISTORY_WINDOW));
    const thisTurn = [
      summary ? `<conversation_summary>\n${summary}\n</conversation_summary>` : "",
      renderPlannerContext(ctx),
      input.answersCardId ? "The message below answers your last clarification question." : "",
      `${isEvent ? "System event" : "Current message"}:\n${content}`,
    ].filter(Boolean).join("\n\n");
    modelMessages.push({ role: "user", content: thisTurn });

    const toolCtx: ToolContext = {
      db,
      employee: employee ?? { id: "system", name: "System", role: "manager", locationId: null, locationName: null, email: null, onShift: true },
      conversationId: conversation.id,
      messageId: assistantMsg.id,
      disruptionId: conversation.disruptionId,
      emit,
      addPart: p => parts.push(p),
      signal,
      dataVersion,
      data,
    };
    const specs = toolSpecs(tools);
    trace.add("context.snapshot", "succeeded", {
      detail: { historyMessages: history.length, summarisedHistory: Boolean(summary), tools: specs.length, dataVersion, ordersAtRisk: ctx.atRisk.orders },
    });

    // 3. The agent loop. A fallback is safe only before any visible text or tool call.
    const runWithModel = async (ref: string) => {
      const { model } = modelForRole("agent", { provider, agent: "planner", modelRef: ref });
      const agent = createPlannerAgent({
        model,
        instructions: PROMPTS.planner.system,
        tools: buildToolSet(specs, async (name, toolInput) => {
          toolExecutions++;
          parts.push({ type: "tool", name });
          trace.add("tool.proposed", "succeeded", { name, stepIndex: currentStep, detail: { input: summariseToolInput(toolInput) } });
          trace.add("tool.started", "started", { name, stepIndex: currentStep });
          const toolStarted = Date.now();
          const result = await runTool(tools, name, toolInput, toolCtx);
          // The result content is never traced: it can hold customer contact details.
          trace.add("tool.finished", result.isError ? "failed" : "succeeded", {
            name,
            stepIndex: currentStep,
            durationMs: Date.now() - toolStarted,
            detail: result.isError ? { error: toolErrorMessage(result.content) } : { resultChars: result.content.length },
          });
          return result;
        }),
        maxOutputTokens: 16_000,
        tokenBudget: PLANNER_DEFAULTS.tokenBudget,
      });
      await runAgentStream(agent, { messages: modelMessages, abortSignal: signal }, {
        onText: delta => {
          if (firstTextMs === null) {
            firstTextMs = Date.now() - started;
            trace.add("stream.first_text", "succeeded", { name: ref, stepIndex: currentStep });
          }
          text += delta;
          emit("text.delta", { text: delta });
        },
        onReasoning: delta => {
          const last = parts.at(-1);
          if (last?.type === "reasoning") last.text += delta;
          else parts.push({ type: "reasoning", text: delta });
          emit("reasoning.delta", { text: delta });
        },
        // Keep a blank line between text written before and after a tool call.
        onStepStart: index => {
          currentStep = index;
          stepStartedAt = Date.now();
          if (index > 0 && text && !/\s$/.test(text)) {
            text += "\n\n";
            emit("text.delta", { text: "\n\n" });
          }
        },
        onStepEnd: (step, stepCost) => {
          trace.add("model_call.finished", "succeeded", {
            name: ref,
            stepIndex: step.index,
            durationMs: Date.now() - stepStartedAt,
            tokensIn: step.tokensIn,
            tokensOut: step.tokensOut,
            costUsd: stepCost,
            detail: { finishReason: step.finishReason, toolCalls: step.toolCalls },
          });
          steps.push(step);
          tokensIn += step.tokensIn;
          tokensOut += step.tokensOut;
          if (stepCost !== null) costUsd = (costUsd ?? 0) + stepCost;
        },
      });
    };

    try {
      await runWithModel(agentModel);
    } catch (primaryError) {
      const fallback = isLocal ? null : modelRef("agentFallback");
      if (!signal.aborted && text.length === 0 && toolExecutions === 0 && fallback && fallback !== agentModel) {
        console.warn("primary planner model failed before output; retrying with the fallback", { conversationId: conversation.id, error: failureLabel(primaryError) });
        trace.add("fallback.started", "started", { name: fallback, detail: { primaryModel: agentModel, error: failureLabel(primaryError) } });
        agentModel = fallback;
        await runWithModel(agentModel);
      } else {
        throw primaryError;
      }
    }
    if (steps.length >= PLANNER_DEFAULTS.maxSteps) console.warn("planner reached the step limit", { conversationId: conversation.id });
    if (signal.aborted) status = "stopped";
  } catch (err) {
    if (signal.aborted) {
      status = "stopped";
    } else {
      status = "error";
      failure = failureLabel(err);
      console.error("planner turn failed", { conversationId: conversation.id, error: failure });
      emit("error", { message: "Something went wrong while writing this reply. Please try again.", messageId: assistantMsg.id });
    }
  } finally {
    clearInterval(heartbeat);
    activeTurns.delete(assistantMsg.id);
    input.signal.removeEventListener("abort", onOuterAbort);
  }

  // 4. Save the reply in whatever state it reached. A stopped reply keeps the text so far.
  await db.update(messages).set({ content: text, parts, status, tokensIn, tokensOut, model: agentModel }).where(eq(messages.id, assistantMsg.id));
  await db.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, conversation.id));

  // 5. Record the run and its trace.
  const durationMs = Date.now() - started;
  const terminal = TERMINAL_EVENT[status];
  trace.add(terminal.kind, terminal.status, {
    name: agentModel,
    durationMs,
    tokensIn,
    tokensOut,
    costUsd,
    detail: { chars: text.length, parts: parts.length, toolExecutions, ...(failure ? { error: failure } : {}) },
  });
  const runId = await recordAgentRun(db, {
    agent: "planner",
    trigger,
    promptVersion: PROMPTS.planner.version,
    model: agentModel,
    status: status === "error" ? "error" : status === "stopped" ? "stopped" : "ok",
    durationMs,
    tokensIn,
    tokensOut,
    costUsd,
    steps,
    output: { ...(failure ? { error: failure } : { chars: text.length, parts: parts.length, status }), firstTextMs, dataVersion, userMessageId: userMsg.id },
    conversationId: conversation.id,
    messageId: assistantMsg.id,
    employeeId: employee?.id ?? null,
  });
  await trace.persist(db, runId);
  emit("message.end", { messageId: assistantMsg.id, status });
  return { userMessageId: userMsg.id, assistantMessageId: assistantMsg.id, status };
}

/** Stored messages as model history: text plus one line per visible action; raw tool results are never replayed. */
export function historyToMessages(history: Pick<MessageRow, "role" | "status" | "content" | "parts">[]): AgentMessage[] {
  const out: AgentMessage[] = [];
  for (const m of history) {
    if (m.status === "streaming") continue;
    let content = m.content;
    if (m.role === "assistant") {
      const actions = describeActions(m.parts as MessagePart[]);
      const failed = m.status === "error" ? "[This reply failed before it finished; the user saw an error. Do not assume they saw anything from it.]" : "";
      const stopped = m.status === "stopped" ? "[The user stopped this reply.]" : "";
      content = [content, actions, failed, stopped].filter(s => s.trim()).join("\n\n");
    }
    if (!content.trim()) continue;
    const role: AgentMessage["role"] = m.role === "assistant" ? "assistant" : "user";
    // The API needs alternating roles; merge consecutive messages from the same side.
    const last = out[out.length - 1];
    if (last && last.role === role) last.content += `\n\n${content}`;
    else out.push({ role, content });
  }
  // The new user turn follows, so history must end with the assistant.
  if (out.length && out[out.length - 1]!.role === "user") out.push({ role: "assistant", content: "(no reply)" });
  return out;
}

/** One bracketed line per user-visible action of an assistant turn, for later turns' context. */
export function describeActions(parts: MessagePart[]): string {
  const lines: string[] = [];
  for (const part of parts) {
    if (part.type === "chart") lines.push(`[Chart shown: ${part.spec.kind.replace("_", " ")} "${part.spec.title}" (sourceId ${part.chartId}).]`);
    else if (part.type === "table") lines.push(`[Table shown: "${part.title}" with ${part.rows.length} rows.]`);
    else if (part.type === "recommendation") lines.push(`[Plan card proposed (recommendationId ${part.recommendationId}, revision ${part.revision}). To change it call propose_plan with previousRecommendationId ${part.recommendationId}.]`);
    else if (part.type === "clarification") lines.push(`[You asked: "${part.question}"${part.options?.length ? ` (options: ${part.options.join(" / ")})` : ""}. The next user message answers it.]`);
    else if (part.type === "brief") lines.push(`[Brief updated for disruption ${part.disruptionId}, tab ${part.view}.]`);
    else if (part.type === "event") lines.push(`[${part.text}]`);
  }
  return lines.join("\n");
}
