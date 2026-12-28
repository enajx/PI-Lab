import { getAgent } from "@pi-lab/shared/agents/catalog"
import { ChevronDown } from "lucide-react"
import { AgentIcon } from "../components/AgentIcon"
import { useTranslate } from "../i18n/language"

/** A new session starts empty. Existing chats use the handoff preview before sharing any text. */
export function ChatAgent({ agentId, onChoose }: { agentId: string; onChoose?: () => void }) {
  const t = useTranslate()
  return (
    <button
      type="button"
      data-testid="chat-agent"
      className="ms-auto flex h-7 items-center gap-1.5 rounded-lg px-2 enabled:hover:bg-muted enabled:hover:text-foreground"
      title={onChoose ? t("Change agent") : undefined}
      disabled={!onChoose}
      onClick={onChoose}
    >
      <AgentIcon id={agentId} />
      {getAgent(agentId)?.label ?? agentId}
      {onChoose && <ChevronDown aria-hidden className="size-3" />}
    </button>
  )
}
