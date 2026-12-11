import { z } from "zod";
import { getDb } from "@sto/db";
import { conflict, handle, HttpError, parseBody } from "@/lib/http";
import { resolveChatModel } from "@/lib/server/agent/ai";
import { failStaleStreams, getVisibleConversation, hasStreamingReply } from "@/lib/server/agent/repository";
import { runPlannerTurn } from "@/lib/server/agent/run-turn";
import { createSseStream } from "@/lib/server/sse";
import { requireRole, WORKSPACE_ROLES } from "@/lib/server/session";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
/** A planner turn can take minutes of model and tool calls (docs/05). */
export const maxDuration = 300;

const sendSchema = z.object({
  content: z.string().trim().min(1).max(8000),
  /** Set when the message answers a clarification card. */
  cardId: z.string().uuid().optional(),
  /** The composer's model choice; the server maps it to a configured model. */
  model: z.enum(["cloud", "local"]).optional(),
}).strict();

/** Send a message; the reply streams back as server-sent events on this response. */
export function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle("POST /api/chat/conversations/:id/messages", async () => {
    const employee = await requireRole(...WORKSPACE_ROLES);
    const db = await getDb();
    const conversation = await getVisibleConversation(db, employee.id, (await params).id);
    const body = await parseBody(request, sendSchema);
    if (!resolveChatModel(body.model)) throw new HttpError(400, `The ${body.model} model is not set up on this server.`);
    await failStaleStreams(db, conversation.id);
    if (await hasStreamingReply(db, conversation.id)) throw conflict("A reply is still being written in this chat. Wait for it or stop it.");

    // Errors above are normal JSON responses; from here on the response is a stream.
    const { response, writer } = createSseStream(request.signal);
    const controller = new AbortController();
    writer.onClose(() => controller.abort());
    void (async () => {
      try {
        await runPlannerTurn({
          conversation,
          employee,
          content: body.content,
          answersCardId: body.cardId ?? null,
          modelId: body.model,
          emit: (event, data) => writer.send(event, data),
          signal: controller.signal,
          db,
        });
      } catch (err) {
        console.error("chat stream failed", err instanceof Error ? err.message : err);
        writer.send("error", { message: err instanceof HttpError ? err.message : "Something went wrong. Please try again." });
      } finally {
        writer.end();
      }
    })();
    return response;
  });
}
