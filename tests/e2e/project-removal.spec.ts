import { stat } from "node:fs/promises"
import { join } from "node:path"
import { startAgent, test } from "./fixtures/chatProfile"
import { expect } from "./fixtures/playwright"
import { connectServer } from "./fixtures/serverClient"

test.skip(process.platform === "win32", "POSIX stand-in")

test("Project removal lets a running agent continue or stops it before removing the project", async ({
  profile,
}) => {
  test.setTimeout(120_000)
  const page = await profile.launch()
  const project = page.getByTestId("project-item")
  await project.click()
  const sessionId = await startAgent(page, "Claude Code")
  const connection = connectServer(profile.dir)
  const isAlive = async () =>
    (await connection.client.terminal.list.query()).some(
      (session) => session.id === sessionId && session.alive,
    )
  const remove = async () => {
    await project.click({ button: "right" })
    await page.getByTestId("project-remove").click()
  }
  const dialog = page.getByRole("alertdialog", { name: "Agents are still running" })
  try {
    expect(await isAlive()).toBe(true)
    await remove()
    await expect(dialog).toBeVisible()
    await dialog.getByRole("button", { name: "Cancel" }).click()
    await expect(dialog).toHaveCount(0)
    await expect(project).toBeVisible()
    expect(await isAlive()).toBe(true)

    await remove()
    await dialog.getByRole("button", { name: "Hide project and keep agents running" }).click()
    await expect(project).toHaveCount(0)
    expect(await isAlive()).toBe(true)

    const [hidden] = await connection.client.projects.list.query()
    await connection.client.projects.setArchived.mutate({ id: hidden.id, archived: false })
    await page.reload()
    await remove()
    await dialog.getByRole("button", { name: "Stop agents and remove project" }).click()
    await expect(project).toHaveCount(0)
    expect(await isAlive()).toBe(false)
    expect(await connection.client.projects.list.query()).toEqual([])
    expect((await stat(join(profile.dir, "sample", ".git"))).isDirectory()).toBe(true)
  } finally {
    connection.close()
  }
})
