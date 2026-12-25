import { createFileRoute, redirect } from "@tanstack/react-router"
import { readShowLabSection } from "../../../preferences/preferences"
import { LabManager } from "./components/LabManager/LabManager"

/** The sidebar and direct links share the same opt-in setting. */
export const Route = createFileRoute("/_shell/science/lab")({
  beforeLoad: () => {
    if (!readShowLabSection()) throw redirect({ to: "/" })
  },
  component: LabManager,
})
