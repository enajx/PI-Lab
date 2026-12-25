/** Shared draggable main-panel headers, aligned to the main panel in either sidebar layout. */
export function titleBarHeaderClass(collapsed: boolean): string {
  return collapsed ? "app-drag px-6 pt-7 pb-3" : "app-drag px-6"
}

/** Keep inset headers aligned to the main panel in either sidebar layout. */
export function titleBarInsetHeaderClass(collapsed: boolean): string {
  return collapsed ? "app-drag pt-7" : "app-drag"
}

/** Exclude interactive header controls from the window drag region. */
export function titleBarControlClass(_collapsed: boolean): string {
  return "app-no-drag"
}
