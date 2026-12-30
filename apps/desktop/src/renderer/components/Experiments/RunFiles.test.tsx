import { fireEvent, render, screen } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import { RunFiles } from "./RunFiles"

const navigate = vi.fn()
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }))
vi.mock("../../machines/machines", () => ({ useMachineScope: () => ({ machineId: "remote" }) }))

/** The route must include the project host and exact path, even for identical filenames. */
test("Open in Analysis keeps the run and its machine with a mocked router", () => {
  const onClose = vi.fn()
  const runs = ["first", "second"].map((name) => ({
    name,
    files: [`results/trial/${name}/run.db`, `results/trial/${name}/run.db-wal`],
  }))
  render(<RunFiles projectId="p" item={{ runs }} onClose={onClose} />)
  expect(screen.queryByText(/db-wal/)).toBeNull()
  const file = "results/trial/second/run.db"
  fireEvent.click(screen.getByRole("button", { name: `Open in Analysis: ${file}` }))
  expect(navigate).toHaveBeenCalledWith({
    to: "/science/analysis",
    search: { projectId: "p", machineId: "remote", file },
  })
  expect(onClose).toHaveBeenCalledOnce()
})
