"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { chatKeys, chatQueries, createConversation } from "@/features/chat/api/chat.api";
import { attachToMessage } from "@/features/import/api/import.api";
import { ChatWorkspace } from "@/features/chat/components/chat-workspace";
import { NewChatHome } from "@/features/chat/components/new-chat-home";
import { messageOf } from "@/lib/api/api-error";
import { useChatUi } from "@/stores/chat-ui.store";
import { WorkspaceView } from "./workspace-view";

/** `/`: chat on the left (home until a conversation is open), brief on the right. */
export function WorkspacePage() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const conversationId = params.get("c");
  const config = useQuery(chatQueries.config());

  async function start(content: string, attachment: { name: string; content: string } | null) {
    try {
      const conversation = await createConversation();
      const text = attachment ? await attachToMessage(content, attachment, conversation.id) : content;
      useChatUi.getState().queuePendingMessage(conversation.id, { content: text, attachmentIds: [] });
      await queryClient.invalidateQueries({ queryKey: chatKeys.list() });
      const next = new URLSearchParams(params.toString());
      next.set("c", conversation.id);
      router.push(`${pathname}?${next.toString()}`, { scroll: false });
      return true;
    } catch (error) {
      toast.error(messageOf(error));
      return false;
    }
  }

  return (
    <WorkspaceView
      chat={
        conversationId ? (
          <ChatWorkspace key={conversationId} conversationId={conversationId} />
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <NewChatHome onStart={start} modelLabel={config.data?.modelLabel ?? null} models={config.data?.models} />
          </div>
        )
      }
    />
  );
}
