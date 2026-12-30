import { createFileRoute, redirect } from "@tanstack/react-router"
import { Overview } from "../../../components/Experiments/Overview"
import { useTranslate } from "../../../i18n/language"
import { readShowExperimentsSection } from "../../../preferences/preferences"
import { ScienceTabShell } from "./components/ScienceTabShell"

export const Route = createFileRoute("/_shell/science/experiments")({
  beforeLoad: () => {
    if (!readShowExperimentsSection()) throw redirect({ to: "/" })
  },
  component: ExperimentsRoute,
})

/** Follow experiments without opening a project first. */
function ExperimentsRoute() {
  const t = useTranslate()
  return (
    <ScienceTabShell
      layout="flush"
      testId="science-experiments"
      title={t("Experiments")}
      subtitle={t("Track runs across projects")}
    >
      <Overview standalone />
    </ScienceTabShell>
  )
}
