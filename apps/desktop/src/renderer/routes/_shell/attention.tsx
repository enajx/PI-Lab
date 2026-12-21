import { createFileRoute } from "@tanstack/react-router"
import { AttentionView } from "../../Attention/AttentionView"

/** Action needed: what waits on the user across every project on every machine. */
export const Route = createFileRoute("/_shell/attention")({
  component: AttentionView,
})
