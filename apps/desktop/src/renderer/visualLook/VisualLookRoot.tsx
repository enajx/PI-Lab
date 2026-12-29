import { useEffect, useLayoutEffect } from "react"
import { useVisualLook, watchVisualLook } from "../preferences/preferences"
import "./visualLook.css"

/**
 * Put the chosen look on the page root, where `visualLook.css` restyles the bars, lines
 * and dots that are plain CSS. Default sets nothing, so those keep their own styles.
 */
export function VisualLookRoot() {
  const [look] = useVisualLook()
  useEffect(watchVisualLook, [])
  useLayoutEffect(() => {
    const root = document.documentElement
    if (look === "default") delete root.dataset.visualLook
    else root.dataset.visualLook = look
    return () => {
      delete root.dataset.visualLook
    }
  }, [look])
  return null
}
