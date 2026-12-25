import { expect, test } from "vitest"
import { rememberedChoice } from "./AgentStart"

test("saved session choices retain a read-only sandbox but never replay automatic or full access", () => {
  const readOnly = { permissionMode: "default", sandbox: "read-only", approvalPolicy: "on-request" }
  expect(rememberedChoice(rememberedChoice(readOnly))).toMatchObject({ sandbox: "read-only" })
  for (const permissionMode of ["full", "auto", "approve-for-me"])
    expect(rememberedChoice({ permissionMode, model: "example" })).toEqual({ model: "example" })
  expect(
    rememberedChoice({
      permissionMode: "default",
      sandbox: "danger-full-access",
      approvalPolicy: "never",
    }),
  ).toEqual({})
})
