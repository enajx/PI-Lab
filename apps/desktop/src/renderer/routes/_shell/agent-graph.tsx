import { createFileRoute } from "@tanstack/react-router"
import { AgentGraphView } from "../../AgentGraph/AgentGraphView"
import { useTranslate } from "../../i18n/language"
import { ScienceTabShell } from "./science/components/ScienceTabShell"

/** The agent graph: every live agent on this computer, by project. */
export const Route = createFileRoute("/_shell/agent-graph")({ component: AgentGraphRoute })

function AgentGraphRoute() {
  const t = useTranslate()
  return (
    <ScienceTabShell layout="flush" title={t("Agent graph")}>
      <AgentGraphView />
    </ScienceTabShell>
  )
}
