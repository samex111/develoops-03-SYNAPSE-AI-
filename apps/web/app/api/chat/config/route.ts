import { NextResponse } from "next/server";
import { handle } from "@/lib/http";
import { chatModels, isFakeAi, modelLabel, modelRef } from "@/lib/server/agent/ai";
import { requireRole, WORKSPACE_ROLES } from "@/lib/server/session";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** What the composer shows: the agent model's display name. Never the key or the gateway URL. */
export function GET() {
  return handle("GET /api/chat/config", async () => {
    await requireRole(...WORKSPACE_ROLES);
    return NextResponse.json({
      modelLabel: isFakeAi() ? "Offline model" : modelLabel(modelRef("agent")),
      offline: isFakeAi(),
      models: chatModels().map(({ id, label }) => ({ id, label })),
    });
  });
}
