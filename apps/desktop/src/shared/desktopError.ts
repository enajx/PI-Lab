export const DESKTOP_ERROR_CHANNEL = "pi-lab:desktop-error"
export const DESKTOP_ERROR_SHOWN_CHANNEL = "pi-lab:desktop-error-shown"
export const RELEASES_PAGE = "https://github.com/enajx/PI-Lab/releases"

export interface DesktopError {
  id: string
  message: string
  releaseLinkLabel: string | null
  deadline: number
}

export interface DesktopErrorBridge {
  subscribe(listener: (error: DesktopError) => void): () => void
  shown(id: string): void
}
