import "@pi-lab/ui/styles/globals.css"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { WindowNoticeArea } from "./notifications/WindowNotice"
import { TrayPopover } from "./TrayPopover/TrayPopover"
import { VisualLookRoot } from "./visualLook/VisualLookRoot"

const root = document.getElementById("root")
if (!root) throw new Error("Tray popover root element is missing")
createRoot(root).render(
  <StrictMode>
    <VisualLookRoot />
    <WindowNoticeArea>
      <TrayPopover />
    </WindowNoticeArea>
  </StrictMode>,
)
