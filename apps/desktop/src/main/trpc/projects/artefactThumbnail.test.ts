import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, test } from "vitest"
import { recentArtefactTiles } from "./artefactThumbnail"
import { nodeThumbnailImageProcessor } from "./nodeThumbnailImage"

test("Artefacts takes four recent files within the project and caps file previews", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-lab-artefacts-"))
  const project = join(root, "project")
  try {
    await mkdir(join(project, "results"), { recursive: true })
    await mkdir(join(project, ".git"))
    await writeFile(join(root, "outside.csv"), "outside")
    await symlink(join(root, "outside.csv"), join(project, "linked.csv"))
    await symlink(root, join(project, "linked-folder"))
    await writeFile(join(project, ".git", "excluded.png"), "excluded")
    const files = ["old.csv", "data.csv", "paper.pdf", "results/plot.svg", "movie.webm"]
    for (const [index, name] of files.entries()) {
      const path = join(project, name)
      await writeFile(path, name === "movie.webm" ? Buffer.alloc(1_000_001) : name)
      await utimes(path, index + 1, index + 1)
    }

    const tiles = await recentArtefactTiles(project, nodeThumbnailImageProcessor)
    expect(tiles.map(({ name }) => name)).toEqual([
      "movie.webm",
      "plot.svg",
      "paper.pdf",
      "data.csv",
    ])
    expect(tiles[0]).toMatchObject({ format: "WEBM", image: null, video: null })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
