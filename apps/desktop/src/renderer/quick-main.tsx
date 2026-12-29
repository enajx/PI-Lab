import "@pi-lab/ui/styles/globals.css"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { initializeInterfaceLanguage } from "./i18n/language"
import { WindowNoticeArea } from "./notifications/WindowNotice"
import { applySavedAppearance, ThemeProvider } from "./providers/ThemeProvider"
import { QuickEditor } from "./QuickEditor/QuickEditor"
import { installCloseTabResponder } from "./shortcuts/closeTab"
import { VisualLookRoot } from "./visualLook/VisualLookRoot"

const root = document.getElementById("root")
if (!root) throw new Error("Quick editor root element is missing")
applySavedAppearance()
// The standalone quick editor has no file tabs: Cmd+W always moves the app to the background.
const closeTabBridge = window.piLab?.closeTab
if (closeTabBridge) installCloseTabResponder(closeTabBridge)
void initializeInterfaceLanguage().then(() => {
  createRoot(root).render(
    <StrictMode>
      <VisualLookRoot />
      <ThemeProvider>
        <WindowNoticeArea>
          <QuickEditor fullApp={false} />
        </WindowNoticeArea>
      </ThemeProvider>
    </StrictMode>,
  )
})
