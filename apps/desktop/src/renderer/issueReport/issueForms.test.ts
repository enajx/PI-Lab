import { expect, test } from "vitest"
import { issueFormUrl } from "./issueForms"

test("a beta version already naming its channel only says beta once", () => {
  const url = issueFormUrl("bug", {
    channel: "beta",
    version: "0.1.10-beta",
    commit: null,
    macosVersion: "15.4.1",
  })
  expect(new URL(url).searchParams.get("environment")).toBe("PI Lab 0.1.10-beta, macOS 15.4.1")
})
