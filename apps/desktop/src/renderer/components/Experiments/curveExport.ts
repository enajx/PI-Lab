import { desktopIpc } from "../../trpc/client"
import type { Series } from "./curveSeries"

export type ExportType = "CSV" | "PNG" | "SVG"

/** Keep the title, legend and theme colors when the chart leaves the app. */
function asSvg(chart: SVGSVGElement, title: string, series: Series[]): string {
  const namespace = "http://www.w3.org/2000/svg"
  const svg = document.createElementNS(namespace, "svg")
  const copy = chart.cloneNode(true) as SVGSVGElement
  const width = Number(chart.getAttribute("width"))
  const height = Number(chart.getAttribute("height"))
  const total = height + 48 + series.length * 20
  svg.setAttribute("width", String(width))
  svg.setAttribute("height", String(total))
  svg.setAttribute("viewBox", `0 0 ${width} ${total}`)
  svg.setAttribute("font-family", "system-ui, sans-serif")
  svg.setAttribute("font-size", "12")
  const style = getComputedStyle(chart)
  const foreground = style.getPropertyValue("--foreground").trim() || "#333"
  const bg = document.createElementNS(namespace, "rect")
  bg.setAttribute("width", "100%")
  bg.setAttribute("height", "100%")
  bg.setAttribute("fill", style.getPropertyValue("--background").trim() || "#fff")
  svg.append(bg)
  for (const node of copy.querySelectorAll("[stroke],[fill]")) {
    for (const attr of ["stroke", "fill"]) {
      const key = node.getAttribute(attr)?.match(/^var\((--[^)]+)\)$/)?.[1]
      if (key) node.setAttribute(attr, style.getPropertyValue(key).trim() || foreground)
    }
  }
  copy.setAttribute("y", "32")
  copy.querySelectorAll(".recharts-tooltip-cursor, .recharts-active-dot").forEach((el) => {
    el.remove()
  })
  svg.append(copy)
  for (const [i, label] of [title, ...series.map((line) => line.label)].entries()) {
    const text = document.createElementNS(namespace, "text")
    text.textContent = label
    text.setAttribute("x", i === 0 ? "14" : "36")
    text.setAttribute("y", String(i === 0 ? 21 : height + 32 + i * 20))
    text.setAttribute("fill", foreground)
    if (i === 0) text.setAttribute("font-weight", "600")
    else {
      const marker = document.createElementNS(namespace, "rect")
      marker.setAttribute("x", "14")
      marker.setAttribute("width", "16")
      marker.setAttribute("height", "3")
      marker.setAttribute("y", String(height + 26 + i * 20))
      marker.setAttribute("fill", series[i - 1]?.color ?? foreground)
      svg.append(marker)
    }
    svg.append(text)
  }
  return new XMLSerializer().serializeToString(svg)
}

/** Convert Unicode text into the same data URL format used by chat plot exports. */
function encode(text: string, type: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(new Blob([text], { type }))
  })
}

/** Rasterise the complete chart including the legend at double resolution. */
async function png(src: string): Promise<string> {
  const image = new Image()
  image.src = src
  await image.decode()
  const canvas = document.createElement("canvas")
  canvas.width = image.naturalWidth * 2
  canvas.height = image.naturalHeight * 2
  const context = canvas.getContext("2d")
  if (!context) throw new Error("Cannot draw chart")
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL("image/png")
}

/** Send the selected format through the native save dialog on the desktop. */
export async function exportCurve(
  format: ExportType,
  title: string,
  series: Series[],
  chart: SVGSVGElement | null,
  csv: () => string,
): Promise<void> {
  let dataUrl: string
  if (format === "CSV") dataUrl = await encode(csv(), "text/csv")
  else {
    if (!chart) throw new Error("No chart to export")
    const svg = await encode(asSvg(chart, title, series), "image/svg+xml")
    dataUrl = format === "PNG" ? await png(svg) : svg
  }
  const relPath = `${title.replaceAll(/[^\w.-]+/g, "_").slice(0, 140)}.${format.toLowerCase()}`
  await desktopIpc().desktop.savePlot.mutate({ relPath, dataUrl })
}
