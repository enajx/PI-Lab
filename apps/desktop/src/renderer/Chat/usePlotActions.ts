import { useMutation } from "@tanstack/react-query"
import { useMachineScope } from "../machines/machines"
import { desktopIpc } from "../trpc/client"

type PlotAction = "copy" | "save" | "reveal" | "path" | "preview"
interface Plot {
  workspaceId: string
  relPath: string
  dataUrl: string
}

/** Rasterize formats such as SVG for the native clipboard. */
async function clipboardPng(src: string): Promise<string> {
  const image = new Image()
  image.src = src
  await image.decode()
  const canvas = document.createElement("canvas")
  canvas.width = image.naturalWidth
  canvas.height = image.naturalHeight
  if (canvas.width * canvas.height > 16_777_216) throw new Error("Image too large to copy")
  const context = canvas.getContext("2d")
  if (!context) throw new Error("Cannot copy image")
  context.drawImage(image, 0, 0)
  return canvas.toDataURL("image/png")
}

/** Copy and save the displayed image. Resolve file actions on the owning machine. */
export function usePlotActions() {
  const machine = useMachineScope()
  const mutation = useMutation({
    mutationFn: async ({ action, plot }: { action: PlotAction; plot: Plot }): Promise<void> => {
      const { workspaceId, relPath, dataUrl } = plot
      const entry = { workspaceId, relPath }
      const ipc = desktopIpc()
      switch (action) {
        case "copy":
          return ipc.desktop.copyPlot.mutate(await clipboardPng(dataUrl))
        case "save":
          return ipc.desktop.savePlot.mutate({ relPath, dataUrl })
        case "path": {
          const input = { ...entry, form: "absolute" as const }
          if (machine)
            return navigator.clipboard.writeText(
              await machine.client.files.copyPathText.query(input),
            )
          return ipc.files.copyPath.mutate(input)
        }
        case "reveal":
        case "preview":
          if (machine) throw new Error("Requires a local file")
          return action === "reveal"
            ? ipc.files.reveal.mutate(entry)
            : ipc.desktop.previewPlot.mutate(entry)
      }
    },
  })
  return {
    run: (action: PlotAction, plot: Plot) => mutation.mutate({ action, plot }),
    remote: !!machine,
    error: mutation.error?.message ?? null,
  }
}
