import type { ReactNode } from "react"
import { useVisualLook } from "../preferences/preferences"
import { LookCanvas, type LookDrawing } from "./LookCanvas"
import { type Scene, sceneField } from "./lookPatterns"

/** Draw every scene in the text color around it. */
function inkDrawing(scene: Scene): (canvas: HTMLCanvasElement) => LookDrawing {
  return (canvas) => {
    const { color } = getComputedStyle(canvas)
    return (u, v, time) => ({ density: sceneField(scene, u, v, time), color })
  }
}

const DRAWINGS: Record<Scene, (canvas: HTMLCanvasElement) => LookDrawing> = {
  calm: inkDrawing("calm"),
  routines: inkDrawing("routines"),
  machines: inkDrawing("machines"),
}

/** The usual icon (`children`) of an empty screen in Default, or a small moving scene. */
export function LookScene({ scene, children }: { scene: Scene; children: ReactNode }) {
  const [look] = useVisualLook()
  if (look === "default") return children
  return (
    <LookCanvas
      look={look}
      createDrawing={DRAWINGS[scene]}
      animate
      testId="look-scene"
      className="h-20 w-48 text-muted-foreground"
    />
  )
}
