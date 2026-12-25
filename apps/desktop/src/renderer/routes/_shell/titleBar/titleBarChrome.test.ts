import { describe, expect, test } from "vitest"
import { titleBarHeaderClass, titleBarInsetHeaderClass } from "./titleBarChrome"

describe("title bar spacing beside the collapsed sidebar", () => {
  test("keeps main panel titles aligned at the same inset in either sidebar state", () => {
    expect(titleBarHeaderClass(true)).toContain("px-6")
    expect(titleBarHeaderClass(true)).not.toContain("pl-20")
    expect(titleBarHeaderClass(true)).toContain("pt-7")
  })

  test("does not add a left gap to inset headers when the sidebar is collapsed", () => {
    expect(titleBarInsetHeaderClass(true)).toContain("pt-7")
    expect(titleBarInsetHeaderClass(true)).not.toContain("pl-20")
    expect(titleBarInsetHeaderClass(false)).toBe("app-drag")
  })
})
