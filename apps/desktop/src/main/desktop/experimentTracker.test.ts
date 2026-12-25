import { mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, test } from "vitest"
import { experimentTrackerUrl } from "./experimentTracker"

/** A missing project must not open an unrelated project with the same folder name. */
test("Experiment tracker only selects a project by local path and refuses redirects", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tracker-"))
  const config = join(dir, "config.yaml")
  const link = join(dir, "link")
  await symlink(dir, link, "junction")
  let redirect = false
  const server = createServer((_req, res) => {
    if (redirect) res.writeHead(302, { Location: "/redirect" })
    res.end(
      JSON.stringify({
        projects: [
          { name: "Unavailable", root: join(config, "old") },
          { name: "Test & run", root: link },
        ],
      }),
    )
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const port = (server.address() as AddressInfo).port
  try {
    await writeFile(config, `port: ${port}`)
    const base = `http://127.0.0.1:${port}/`
    expect(await experimentTrackerUrl(config, await realpath(dir))).toEqual(
      `${base}?project=Test%20%26%20run`,
    )
    expect(await experimentTrackerUrl(config, join(dir, "other"))).toEqual(base)
    redirect = true
    await expect(experimentTrackerUrl(config, dir)).rejects.toThrow()
  } finally {
    server.close()
    await rm(dir, { recursive: true, force: true })
  }
})
