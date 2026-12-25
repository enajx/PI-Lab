import { createFileRoute, useNavigate } from "@tanstack/react-router"
import { useContext, useState } from "react"
import { WindowNotice } from "../../notifications/WindowNotice"
import { FirstRunSetup } from "../../setup/FirstRunSetup"
import { SetupCompletionContext } from "../../setup/setupCompletion"

export const Route = createFileRoute("/_shell/setup")({
  component: SetupView,
})

export function SetupView() {
  const navigate = useNavigate()
  const setSetupFinished = useContext(SetupCompletionContext)
  const [error, setError] = useState<string | null>(null)
  const finish = async (): Promise<void> => {
    const bridge = window.piLab?.quickEdit
    if (bridge) {
      const target = await bridge.current()
      if (target) {
        await bridge.showFull(target.id)
        return
      }
    }
    await navigate({ to: "/", replace: true })
  }
  return (
    <>
      {error ? <WindowNotice role="alert" testId="setup-reopen-error" message={error} /> : null}
      <FirstRunSetup
        onClose={(outcome) => {
          setError(null)
          setSetupFinished(outcome === "finished")
          void finish().catch((cause: unknown) => {
            setError(`Could not reopen the file: ${String(cause)}`)
          })
        }}
      />
    </>
  )
}
