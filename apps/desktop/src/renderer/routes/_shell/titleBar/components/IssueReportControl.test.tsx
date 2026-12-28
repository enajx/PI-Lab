import { QueryClient } from "@tanstack/react-query"
import { afterEach, describe, expect, test, vi } from "vitest"
import { AppProviders } from "../../../../providers/AppProviders"
import { createFakeTrpcClient } from "../../../../test/fakeTrpcClient"
import { fireEvent, render, screen } from "../../../../test/render"
import { IssueReportControl } from "./IssueReportControl"

afterEach(() => {
  vi.restoreAllMocks()
})

describe("IssueReportControl", () => {
  test("each menu item opens its GitHub issue form with the environment prefilled", async () => {
    const client = createFakeTrpcClient({
      "system.appInfo": () => ({
        version: "0.9.1",
        channel: "beta",
        commit: null,
        macosVersion: "15.4.1",
      }),
    })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const open = vi.spyOn(window, "open").mockReturnValue(null)
    render(
      <AppProviders client={client} queryClient={queryClient}>
        <IssueReportControl placement="footer" />
      </AppProviders>,
    )

    fireEvent.click(screen.getByTestId("issue-report-control"))
    fireEvent.click(screen.getByRole("menuitem", { name: "Report a bug" }))
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1))
    expect(open).toHaveBeenLastCalledWith(
      "https://github.com/enajx/PI-Lab/issues/new?template=bug_report.yml&environment=PI+Lab+0.9.1+%28Beta%29%2C+macOS+15.4.1",
      "_blank",
    )

    fireEvent.click(screen.getByTestId("issue-report-control"))
    fireEvent.click(screen.getByRole("menuitem", { name: "Request a feature" }))
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(2))
    expect(open).toHaveBeenLastCalledWith(
      "https://github.com/enajx/PI-Lab/issues/new?template=feature_request.yml&environment=PI+Lab+0.9.1+%28Beta%29%2C+macOS+15.4.1",
      "_blank",
    )
  })

  test("an Alpha build names its commit instead of the version", async () => {
    const client = createFakeTrpcClient({
      "system.appInfo": () => ({
        version: "0.0.0",
        channel: "alpha",
        commit: "59ed026e",
        macosVersion: "15.4.1",
      }),
    })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const open = vi.spyOn(window, "open").mockReturnValue(null)
    render(
      <AppProviders client={client} queryClient={queryClient}>
        <IssueReportControl placement="header" />
      </AppProviders>,
    )

    fireEvent.click(screen.getByTestId("issue-report-control"))
    fireEvent.click(screen.getByRole("menuitem", { name: "Report a bug" }))
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1))
    expect(open).toHaveBeenLastCalledWith(
      "https://github.com/enajx/PI-Lab/issues/new?template=bug_report.yml&environment=PI+Lab+Alpha+59ed026e%2C+macOS+15.4.1",
      "_blank",
    )
  })
})
