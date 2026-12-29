import "@pi-lab/ui/styles/globals.css"
import { RouterProvider } from "@tanstack/react-router"
import { lazy, StrictMode, Suspense, useEffect } from "react"
import { createRoot } from "react-dom/client"
import { initializeInterfaceLanguage } from "./i18n/language"
import { WindowNoticeArea } from "./notifications/WindowNotice"
import { AppProviders } from "./providers/AppProviders"
import { createAppRouter } from "./router"
import { isTasksWindow } from "./routes/_shell/utils/tasksWindow"
import { installCloseTabResponder } from "./shortcuts/closeTab"
import { VisualLookRoot } from "./visualLook/VisualLookRoot"

const ArtifactWindow = lazy(() =>
  import("./Chat/ArtifactWindow").then(({ ArtifactWindow }) => ({ default: ArtifactWindow })),
)

const rootElement = document.getElementById("root")
if (!rootElement) {
  throw new Error("Renderer root element #root not found")
}

/**
 * Route OS and terminal file-open requests into the already-running window. The
 * Tasks window takes none: opened files and pending routes go to the main window.
 */
function QuickEditOpenController({ router }: { router: ReturnType<typeof createAppRouter> }) {
  useEffect(() => {
    const bridge = window.piLab?.quickEdit
    if (!bridge || isTasksWindow()) return
    const open = (target: { id: string }): void => {
      if (window.location.hash.startsWith("#/quick-edit")) return
      void bridge
        .resolveRoute(target.id)
        .then((route) => router.navigate({ href: route }))
        .catch((error: unknown) => console.error("Could not route quick file:", error))
    }
    const unsubscribe = bridge.subscribeOpen(open)
    const unsubscribeRoute = bridge.subscribeRoute((route) => {
      if (window.location.hash.startsWith("#/quick-edit")) return
      void router.navigate({ href: route })
    })
    void bridge.routesReady().then((pendingRoute) => {
      if (pendingRoute) {
        void router.navigate({ href: pendingRoute })
        return
      }
      void bridge.current().then((target) => {
        if (
          target &&
          !window.location.hash.startsWith("#/projects/") &&
          !window.location.hash.startsWith("#/settings")
        ) {
          open(target)
        }
      })
    })
    return () => {
      unsubscribe()
      unsubscribeRoute()
    }
  }, [router])
  return null
}

// Answer the native Cmd+W menu for this window for its whole lifetime.
const closeTabBridge = window.piLab?.closeTab
if (closeTabBridge) installCloseTabResponder(closeTabBridge)

void initializeInterfaceLanguage().then(() => {
  const isArtifactWindow = new URLSearchParams(window.location.search).get("window") === "artifact"
  const router = isArtifactWindow ? null : createAppRouter()
  createRoot(rootElement).render(
    <StrictMode>
      <AppProviders>
        <VisualLookRoot />
        {router ? (
          <>
            <QuickEditOpenController router={router} />
            <RouterProvider router={router} />
          </>
        ) : (
          <WindowNoticeArea>
            <Suspense fallback={null}>
              <ArtifactWindow />
            </Suspense>
          </WindowNoticeArea>
        )}
      </AppProviders>
    </StrictMode>,
  )
})
