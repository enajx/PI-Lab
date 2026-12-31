import { isRedirect } from "@tanstack/react-router"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { Route as AnalysisRoute } from "./analysis"
import { Route as ClusterRoute } from "./cluster"
import { Route as SlidesRoute } from "./slides"

/**
 * Guards for the optional-section routes (Cluster / Analysis / Slides). Their `beforeLoad`
 * reads the section preference and throws a `redirect({ to: "/" })` when the
 * section is hidden, so a bookmarked/direct navigation can't reach a surface the
 * user turned off in Settings → Sections. Exercised through the real Route
 * definition's `beforeLoad`, which is the guard's public seam.
 */

type BeforeLoad = () => unknown
type SearchBeforeLoad = (context: { search: Record<string, unknown> }) => unknown
const clusterGuard = ClusterRoute.options.beforeLoad as BeforeLoad
const analysisBeforeLoad = AnalysisRoute.options.beforeLoad as unknown as SearchBeforeLoad
const analysisGuard: BeforeLoad = () => analysisBeforeLoad({ search: {} })

beforeEach(() => {
  window.localStorage.clear()
})

describe("optional-section route guards", () => {
  test("Slides redirects direct links until enabled in Sections", async () => {
    const guard = SlidesRoute.options.beforeLoad as BeforeLoad
    await expect(Promise.resolve().then(guard)).rejects.toMatchObject({ options: { to: "/" } })
    window.localStorage.setItem("pi-lab.sections.showSlides", "true")
    expect(guard).not.toThrow()
  })

  test("Slides requires the local server even when enabled", async ({ onTestFinished }) => {
    window.localStorage.setItem("pi-lab.sections.showSlides", "true")
    vi.stubGlobal("piLab", { localServerOff: true })
    onTestFinished(() => {
      vi.unstubAllGlobals()
    })
    const guard = SlidesRoute.options.beforeLoad as BeforeLoad
    await expect(Promise.resolve().then(guard)).rejects.toMatchObject({ options: { to: "/" } })
  })

  test("Cluster route redirects home when its section is hidden", () => {
    window.localStorage.setItem("pi-lab.sections.showCluster", "false")
    let thrown: unknown
    try {
      clusterGuard()
    } catch (error) {
      thrown = error
    }
    expect(isRedirect(thrown)).toBe(true)
    expect((thrown as { options?: { to?: string } }).options?.to).toBe("/")
  })

  test("Cluster route loads normally when its section is shown (default)", () => {
    expect(() => clusterGuard()).not.toThrow()
  })

  test("Analysis route redirects home when its section is hidden", () => {
    window.localStorage.setItem("pi-lab.sections.showAnalysis", "false")
    let thrown: unknown
    try {
      analysisGuard()
    } catch (error) {
      thrown = error
    }
    expect(isRedirect(thrown)).toBe(true)
    expect((thrown as { options?: { to?: string } }).options?.to).toBe("/")
  })

  test("Analysis route loads normally when its section is shown (default)", () => {
    expect(() => analysisGuard()).not.toThrow()
  })

  test("an Analysis address that names an agent opens it in the Project view", () => {
    const agent = { projectId: "p1", sessionId: "s1", agentId: "codex", agentLabel: "Codex" }
    let thrown: unknown
    try {
      analysisBeforeLoad({ search: { ...agent, machineId: "lab" } })
    } catch (error) {
      thrown = error
    }
    expect(isRedirect(thrown)).toBe(true)
    expect((thrown as { options?: unknown }).options).toMatchObject({
      to: "/m/$machineId/projects/$projectId",
      params: { machineId: "lab", projectId: "p1" },
      search: {
        notificationKind: "agent",
        notificationSessionId: "s1",
        notificationAgentId: "codex",
        notificationLabel: "Codex",
      },
    })
    expect(() =>
      analysisBeforeLoad({ search: { projectId: "p1", file: "results/a.csv" } }),
    ).not.toThrow()
  })
})
