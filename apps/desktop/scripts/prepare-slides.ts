import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

/** Adapt the pinned slides-reveal template for embedded previews only. */
export function prepareSlides(desktop: string): void {
  const src = join(desktop, "resources/slides")
  const out = join(desktop, "out/slides")
  rmSync(out, { recursive: true, force: true })
  mkdirSync(join(out, "scripts"), { recursive: true })
  cpSync(join(src, "template"), join(out, "template"), { recursive: true })
  const runtime = join(src, "template/.slides-reveal")
  for (const file of ["deck-server.py", "qmd_blocks.py"]) {
    const script = readFileSync(join(runtime, "scripts", file), "utf8")
    writeFileSync(join(out, "scripts", file), script.replace(/^DECK = .*$/m, "DECK = os.getcwd()"))
  }
  // The deck's own editor removes itself in an iframe. Mount after it has finished.
  const html = readFileSync(join(runtime, "theme/edit-layout.html"), "utf8")
  const [markup, body] = html.split("<script>")
  if (!markup || !body?.includes("if (saved?.on)"))
    throw Error("Invalid slides-reveal editor template")
  const editor = body
    // At narrow widths Reveal switches to scrolling pages and clips the edited slide.
    .replace(
      "function wire() {",
      "function wire() { Reveal.configure({scrollActivationWidth: 0, minScale: 0.05});",
    )
    .replace(
      "function updateStatus() {",
      "function updateStatus() { parent.postMessage({type:'slides-dirty', dirty:!!dirty()}, '*');",
    )
    .replace(
      "if (file) { reloadBuiltFile(); return true; }",
      "parent.postMessage({type:'slides-dirty', dirty:false}, '*');",
    )
    .replace("</script>", "")
    .replace("window.parent !== window", "window.parent === window")
    .replace("if (saved?.on)", "if (!saved) enter(false); else if (saved.on)")
  writeFileSync(
    join(out, "pilab-editor.html"),
    `<template id="pilab-editor">${markup}</template>
<script>
document.addEventListener("DOMContentLoaded", () => {
  document.body.append(document.getElementById("pilab-editor").content.cloneNode(true));
  ${editor}
  ${readFileSync(join(src, "embedded.js"), "utf8")}
});
</script>`,
  )
}
