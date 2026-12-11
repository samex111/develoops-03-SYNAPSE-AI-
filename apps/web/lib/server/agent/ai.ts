/**
 * The app's model provider: the live Nebius stack (`liveProvider()`: limiter, retries, cost) or,
 * with `AI_PROVIDER=fake`, one scripted `FakeProvider` per process that tests can queue replies on.
 * Model refs come from `AI_MODEL_AGENT`, `AI_MODEL_AGENT_FALLBACK`, `AI_MODEL_FAST`.
 */
import "server-only";
import { FakeProvider, liveProvider, modelRefFor, type AiProvider, type Role } from "@sto/agent";

const globalForAi = globalThis as unknown as { stoFakeProvider?: FakeProvider; stoProviderOverride?: AiProvider };

export function isFakeAi(): boolean {
  return process.env.AI_PROVIDER === "fake";
}

/** The provider every agent call goes through. */
export function appProvider(): AiProvider {
  if (globalForAi.stoProviderOverride) return globalForAi.stoProviderOverride;
  if (isFakeAi()) return (globalForAi.stoFakeProvider ??= new FakeProvider());
  return liveProvider();
}

/** Tests: route agent calls to this provider (pass null to clear). */
export function useProviderForTests(provider: AiProvider | null): void {
  globalForAi.stoProviderOverride = provider ?? undefined;
}

/** The configured model ref for a role, or null when not set (the fallback role is optional). */
export function modelRef(role: Role): string | null {
  try {
    return modelRefFor(role);
  } catch {
    return isFakeAi() ? `fake:${role}` : null;
  }
}

/** A short display name for the composer's model label: "nebius:deepseek-ai/DeepSeek-V4-Pro-0813" → "DeepSeek V4 Pro". */
export function modelLabel(ref: string | null): string {
  if (!ref) return "Model not set";
  const id = ref.split(":").slice(1).join(":").split("/").pop() ?? ref;
  return id
    .replace(/-\d{4}$/, "")
    .replace(/-fast$/i, " Fast")
    .replace(/-/g, " ")
    .trim();
}

/** The models the chat composer offers: the hosted planner model, and a local one when `AI_MODEL_LOCAL` is set. */
export type ChatModelId = "cloud" | "local";
export interface ChatModelOption {
  id: ChatModelId;
  label: string;
  ref: string;
}

export function chatModels(): ChatModelOption[] {
  const list: ChatModelOption[] = [];
  const cloud = modelRef("agent");
  if (cloud) list.push({ id: "cloud", label: isFakeAi() ? "Offline model" : modelLabel(cloud), ref: cloud });
  const local = process.env.AI_MODEL_LOCAL?.trim();
  if (local) list.push({ id: "local", label: `${modelLabel(local)} (local)`, ref: local });
  return list;
}

/** The model ref for a composer choice, or null when that choice is not set up. Clients never send a ref. */
export function resolveChatModel(id: ChatModelId | undefined): string | null {
  return chatModels().find(m => m.id === (id ?? "cloud"))?.ref ?? null;
}
