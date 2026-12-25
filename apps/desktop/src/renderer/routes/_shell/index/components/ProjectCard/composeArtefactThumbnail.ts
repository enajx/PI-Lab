import type { ArtefactTile } from "../../../../../../main/trpc/projects/artefactThumbnail"

const WIDTH = 640
const HEIGHT = 256
const GLYPHS = " .:-=+*#%@"

/** Load a still preview or a video's first frame and release resources after drawing. */
async function drawPreview(
  tile: ArtefactTile,
  draw: (source: CanvasImageSource, width: number, height: number) => void,
): Promise<boolean> {
  if (tile.image) {
    const image = new Image()
    image.src = tile.image
    if (
      !(await image.decode().then(
        () => true,
        () => false,
      ))
    )
      return false
    draw(image, image.naturalWidth, image.naturalHeight)
    return true
  }
  if (!tile.video) return false
  const video = document.createElement("video")
  const bytes = Uint8Array.from(atob(tile.video.base64), (byte) => byte.charCodeAt(0))
  const url = URL.createObjectURL(new Blob([bytes], { type: tile.video.mime }))
  video.muted = true
  video.preload = "auto"
  // Load one frame without playing the video. Reject oversized metadata and
  // bound the wait for unsupported codecs or truncated files.
  try {
    const loaded = await new Promise<boolean>((resolve) => {
      const timeout = window.setTimeout(() => resolve(false), 1500)
      const finish = (value: boolean) => {
        window.clearTimeout(timeout)
        resolve(value)
      }
      video.onloadedmetadata = () => {
        if (video.videoWidth * video.videoHeight > 4_194_304) finish(false)
      }
      // loadeddata can fire before Chromium makes the first frame available to drawImage.
      video.requestVideoFrameCallback(() => finish(video.videoWidth > 0 && video.videoHeight > 0))
      video.onerror = () => finish(false)
      video.src = url
    })
    if (!loaded || video.videoWidth * video.videoHeight > 4_194_304) return false
    draw(video, video.videoWidth, video.videoHeight)
    return true
  } finally {
    video.removeAttribute("src")
    video.load()
    URL.revokeObjectURL(url)
  }
}

/** Convert the collage's luminance into a fixed-width ASCII drawing. */
function drawAscii(canvas: HTMLCanvasElement, context: CanvasRenderingContext2D): void {
  const columns = 100
  const rows = 24
  const sample = document.createElement("canvas")
  sample.width = columns
  sample.height = rows
  const sampling = sample.getContext("2d")
  if (!sampling) throw new Error("Could not sample thumbnail pixels.")
  sampling.drawImage(canvas, 0, 0, columns, rows)
  const pixels = sampling.getImageData(0, 0, columns, rows).data
  context.fillStyle = "#111111"
  context.fillRect(0, 0, WIDTH, HEIGHT)
  context.fillStyle = "#eeeeee"
  context.font = "10px monospace"
  context.textBaseline = "top"
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const index = (row * columns + column) * 4
      const brightness =
        ((pixels[index] ?? 0) * 0.2126 +
          (pixels[index + 1] ?? 0) * 0.7152 +
          (pixels[index + 2] ?? 0) * 0.0722) /
        255
      context.fillText(
        GLYPHS[Math.min(GLYPHS.length - 1, Math.floor(brightness * GLYPHS.length))] ?? " ",
        (column * WIDTH) / columns,
        (row * HEIGHT) / rows,
      )
    }
  }
}

/** Combine the bounded previews into a single still thumbnail for cards and badges. */
export async function composeArtefactThumbnail(
  tiles: ArtefactTile[],
  ascii: boolean,
): Promise<string> {
  const canvas = document.createElement("canvas")
  canvas.width = WIDTH
  canvas.height = HEIGHT
  const context = canvas.getContext("2d")
  if (!context) throw new Error("Could not draw the artefacts thumbnail.")
  context.fillStyle = "#111827"
  context.fillRect(0, 0, WIDTH, HEIGHT)
  const columns = Math.min(2, tiles.length)
  const rows = Math.ceil(tiles.length / columns)
  const width = WIDTH / columns
  const height = HEIGHT / rows
  for (const [index, tile] of tiles.entries()) {
    const x = (index % columns) * width
    const y = Math.floor(index / columns) * height
    context.fillStyle = "#273449"
    context.fillRect(x + 2, y + 2, width - 4, height - 4)
    const rendered = await drawPreview(tile, (source, sourceWidth, sourceHeight) => {
      const scale = Math.min((width - 4) / sourceWidth, (height - 4) / sourceHeight)
      const drawWidth = sourceWidth * scale
      const drawHeight = sourceHeight * scale
      context.drawImage(
        source,
        x + (width - drawWidth) / 2,
        y + (height - drawHeight) / 2,
        drawWidth,
        drawHeight,
      )
    })
    if (rendered) continue
    context.fillStyle = "#dbeafe"
    context.textAlign = "center"
    context.textBaseline = "middle"
    context.font = "bold 24px sans-serif"
    context.fillText(tile.format, x + width / 2, y + height / 2 - 12)
    context.font = "14px sans-serif"
    context.fillText(tile.name.slice(0, 48), x + width / 2, y + height / 2 + 16, width - 24)
  }
  if (ascii) drawAscii(canvas, context)
  return canvas.toDataURL("image/png")
}
