import { createFileRoute } from "@tanstack/react-router"
import { AttentionView } from "../../Attention/AttentionView"

/** Action needed: what waits on the user across every project on every machine. */
export const Route = createFileRoute("/_shell/attention")({
  validateSearch: (search: Record<string, unknown>): { decisions?: boolean } =>
    search.decisions === true ? { decisions: true } : {},
  component: AttentionRoute,
})

function AttentionRoute() {
  return <AttentionView decisions={Route.useSearch().decisions === true} />
}
