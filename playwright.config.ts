import { defineConfig } from "@playwright/test"

// Whole-app checks drive the built Electron application with isolated project data.
export default defineConfig({
  testDir: "./tests/e2e",
  outputDir: "./.cache/test-results",
  // One temp folder per run, removed at the end with any app, helper or daemon still using it.
  globalSetup: "./tests/support/runFolder.ts",
  fullyParallel: false,
  // Packaged channel tests inspect shared app paths and process guards.
  workers: 1,
  reporter: [["list"]],
  use: {
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
})
