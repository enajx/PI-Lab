import { defineConfig } from "vitest/config"

// Main-process tests use Node; renderer tests use jsdom.
export default defineConfig({
  test: {
    // One temp folder per run, removed at the end with any process still using it.
    globalSetup: ["tests/support/runFolder.ts"],
    projects: [
      {
        test: {
          name: "node",
          environment: "node",
          include: [
            "packages/*/src/**/*.test.ts",
            "apps/desktop/src/main/**/*.test.ts",
            "apps/desktop/src/server/**/*.test.ts",
            "apps/desktop/scripts/**/*.test.ts",
            "tests/support/**/*.test.ts",
          ],
          // Git calls read a test config, not the developer's (see the file).
          setupFiles: ["tests/support/gitTestEnv.ts"],
        },
      },
      {
        test: {
          name: "renderer-unit",
          environment: "jsdom",
          include: ["apps/desktop/src/renderer/**/*.test.{ts,tsx}"],
          setupFiles: ["apps/desktop/src/renderer/test/setup.ts"],
        },
      },
    ],
  },
})
