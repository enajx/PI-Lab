import { getDocument, PDFWorker } from "pdfjs-dist/legacy/build/pdf.mjs"
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url"

/** Keep just a first-page image after rendering a visible report. */
export async function pdfThumbnail(base64: string): Promise<string> {
  // Like PdfViewer, start the file worker directly. The app CSP blocks blob workers.
  const port = new Worker(workerUrl, { type: "module" })
  const worker = new PDFWorker({ port } as unknown as ConstructorParameters<typeof PDFWorker>[0])
  const assets = new URL("pdfjs/", document.baseURI).href
  const task = getDocument({
    worker,
    data: Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)),
    cMapUrl: `${assets}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${assets}standard_fonts/`,
    wasmUrl: `${assets}wasm/`,
    iccUrl: `${assets}iccs/`,
  })
  return task.promise
    .then(async (pdf) => {
      const page = await pdf.getPage(1)
      const { width, height } = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({ scale: 720 / Math.max(width, height) })
      const canvas = document.createElement("canvas")
      canvas.width = Math.ceil(viewport.width)
      canvas.height = Math.ceil(viewport.height)
      await page.render({ canvas, viewport }).promise
      return canvas.toDataURL()
    })
    .finally(() =>
      task.destroy().finally(() => {
        worker.destroy()
        port.terminate()
      }),
    )
}
