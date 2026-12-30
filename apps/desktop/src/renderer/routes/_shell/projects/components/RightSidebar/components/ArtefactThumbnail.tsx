import { useQuery } from "@tanstack/react-query"
import { FileText, Film, Globe, Image as ImageIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { isHtmlPath } from "../../../../../../components/HtmlPreview"
import { useTRPCClient } from "../../../../../../trpc/react"
import type { RouterOutputs } from "../../../../../../trpc/types"

export type Artefact = RouterOutputs["files"]["artefacts"]["entries"][number]

/** Fetch only visible files. Keep videos, oversized files and unreadable previews clickable. */
export function ArtefactThumbnail({ entry, large }: { entry: Artefact; large: boolean }) {
  const { workspaceId, relPath, mtimeMs, size } = entry
  const client = useTRPCClient()
  const pdf = /\.pdf$/i.test(relPath)
  const video = /\.(mov|mp4|webm)$/i.test(relPath)
  const html = isHtmlPath(relPath)
  const Icon = html ? Globe : video ? Film : pdf ? FileText : ImageIcon
  const ref = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    if (!ref.current || typeof IntersectionObserver === "undefined") return
    const observer = new IntersectionObserver(([item]) => setVisible(item?.isIntersecting ?? false))
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [])
  const preview = useQuery({
    queryKey: ["artefact-thumbnail", workspaceId, relPath, mtimeMs, size],
    enabled: visible && !video && !html && (!pdf || size <= 12_000_000),
    staleTime: Infinity,
    gcTime: 15_000,
    retry: false,
    queryFn: async () => {
      if (pdf) {
        const { pdfThumbnail } = await import("./pdfThumbnail")
        return pdfThumbnail((await client.pdf.read.query({ workspaceId, relPath })).base64)
      }
      const { dataUrl } = await client.files.artefactImage.query({ workspaceId, relPath })
      const image = new Image()
      image.src = dataUrl
      await image.decode()
      const scale = Math.min(1, 720 / Math.max(image.naturalWidth, image.naturalHeight))
      if (scale === 1) return dataUrl
      const canvas = document.createElement("canvas")
      canvas.width = Math.ceil(image.naturalWidth * scale)
      canvas.height = Math.ceil(image.naturalHeight * scale)
      canvas.getContext("2d")?.drawImage(image, 0, 0, canvas.width, canvas.height)
      return canvas.toDataURL()
    },
  })
  return (
    <span
      ref={ref}
      aria-hidden="true"
      title={preview.error?.message}
      className={`flex shrink-0 items-center justify-center overflow-hidden rounded border border-border bg-muted/40 text-muted-foreground ${large && preview.data ? "w-full" : "h-11 w-14"}`}
    >
      {preview.data ? (
        <img
          src={preview.data}
          alt=""
          className={`w-full object-contain ${large ? "max-h-72" : "h-full"}`}
        />
      ) : (
        <Icon className="size-4" />
      )}
    </span>
  )
}
