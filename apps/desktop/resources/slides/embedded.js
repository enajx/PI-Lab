/** Resize the embedded source panel without changing the deck's theme. */
const panel = document.querySelector("#edit-layer .el-panel")
if (panel) {
  const grip = document.createElement("div")
  grip.setAttribute("role", "separator")
  grip.setAttribute("aria-label", "Resize slide editor")
  grip.setAttribute("aria-orientation", "vertical")
  grip.style.cssText =
    "position:absolute;left:0;top:0;bottom:0;width:7px;cursor:col-resize;touch-action:none"
  grip.onpointerdown = (event) => {
    event.preventDefault()
    grip.setPointerCapture(event.pointerId)
  }
  grip.onpointermove = (event) => {
    if (!grip.hasPointerCapture(event.pointerId)) return
    document.documentElement.style.setProperty(
      "--editor-width",
      `clamp(230px, ${innerWidth - event.clientX}px, 75vw)`,
    )
    window.dispatchEvent(new Event("resize"))
  }
  panel.append(grip)
}

// Electron blocks pop-ups. Keep the print page in this deck's own origin.
if (!location.search.includes("print-pdf")) {
  const open = window.open.bind(window)
  window.open = (url, ...args) => {
    const target = new URL(url, location.href)
    if (target.origin !== location.origin || !target.searchParams.has("print-pdf"))
      return open(url, ...args)
    document.getElementById("slides-print")?.remove()
    const print = document.createElement("iframe")
    print.title = "Print slides"
    print.id = "slides-print"
    print.style.cssText = "position:fixed;left:-2000px;top:0;width:1600px;height:900px;border:0"
    print.src = target.href
    print.onload = () => print.contentWindow.addEventListener("afterprint", () => print.remove())
    document.body.append(print)
    return print.contentWindow
  }
}
