import { BUILTIN_AGENTS } from "@pi-lab/shared"
import { describe, expect, test } from "vitest"
import { classifyRenderedAgentScreen } from "../activity/classifyScreen"
import {
  buildAgentCatalog,
  TEST_ACTIVITY_AGENT_ID,
  TEST_AGENT_ID,
  TEST_WAITING_AGENT_ID,
} from "./context"

describe("buildAgentCatalog", () => {
  test("normal mode is exactly the built-ins (no test agent leaks in)", () => {
    const catalog = buildAgentCatalog(false, null)
    expect(catalog).toEqual(BUILTIN_AGENTS)
    expect(catalog.some((agent) => agent.id === TEST_AGENT_ID)).toBe(false)
  })

  test("test mode appends the deterministic test agent after the built-ins", () => {
    const catalog = buildAgentCatalog(true, null)
    // Built-ins are preserved, in order, ahead of the test agent.
    expect(catalog.slice(0, BUILTIN_AGENTS.length)).toEqual(BUILTIN_AGENTS)
    const testAgent = catalog.find((agent) => agent.id === TEST_AGENT_ID)
    const activityAgent = catalog.find((agent) => agent.id === TEST_ACTIVITY_AGENT_ID)
    expect(testAgent).toBeDefined()
    // It runs a local binary with a marker-emitting one-liner — no network/creds.
    expect(testAgent?.command).toBe(process.execPath)
    expect(testAgent?.defaultArgs?.join(" ")).toContain("AGENT-UI-OK")
    expect(activityAgent?.command).toBe(process.execPath)
    expect(activityAgent?.defaultArgs?.join(" ")).toContain("AGENT-ACTIVE")
  })

  test("test mode has a waiting agent whose prompt the monitor reads as a permission request", () => {
    const waiting = buildAgentCatalog(true, null).find(
      (agent) => agent.id === TEST_WAITING_AGENT_ID,
    )
    expect(waiting?.command).toBe(process.execPath)
    const script = waiting?.defaultArgs?.join(" ") ?? ""
    const printed = /write\('([^']*)\\n'\)/.exec(script)?.[1] ?? ""
    expect(classifyRenderedAgentScreen(printed).kind).toBe("permission")
    expect(buildAgentCatalog(false, null).some((agent) => agent.id === TEST_WAITING_AGENT_ID)).toBe(
      false,
    )
  })
})
