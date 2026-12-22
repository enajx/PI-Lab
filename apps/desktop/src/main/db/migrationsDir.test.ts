import { join } from "node:path"
import { expect, test } from "vitest"
import { resolveBundledChatMigrationsDir, resolveBundledMigrationsDir } from "./migrationsDir"

// Tests run from the repo root. In a worktree inside the main checkout
// (`.worktrees/<name>`), `../../packages` is the main checkout's: the root's own
// migrations must win.
test("a source run from the repo root uses that checkout's migrations", () => {
  expect(resolveBundledMigrationsDir()).toBe(join(process.cwd(), "packages", "local-db", "drizzle"))
})

test("a source run finds chat migrations from the same checkout", () => {
  expect(resolveBundledChatMigrationsDir()).toBe(
    join(process.cwd(), "packages", "local-db", "drizzle-chats"),
  )
})
