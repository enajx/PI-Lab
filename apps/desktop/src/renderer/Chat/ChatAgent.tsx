import { getAgent } from "@pi-lab/shared/agents/catalog"
import { ChevronDown } from "lucide-react"
import { AgentIcon } from "../components/AgentIcon"
import { useTranslate } from "../i18n/language"

/** Show the agent name without a menu when the chat has no agent picker. */
export function ChatAgent({ agentId, onChoose }: { agentId: string; onChoose?: () => void }) {
  const t = useTranslate()
  const label = getAgent(agentId)?.label ?? agentId
  if (!onChoose) {
    return (
      <span data-testid="chat-agent" className="ms-auto px-2">
        {label}
      </span>
    )
  }
  return (
    <button
      type="button"
      data-testid="chat-agent"
      className="ms-auto flex h-7 items-center gap-1.5 rounded-lg px-2 enabled:hover:bg-muted enabled:hover:text-foreground"
      title={t("Change agent")}
      onClick={onChoose}
    >
      <AgentIcon id={agentId} />
      {label}
      <ChevronDown aria-hidden className="size-3" />
    </button>
  )
}
