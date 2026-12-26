import { join } from "node:path"
import { liveSetupProbe, type SetupProbe } from "./probe"

/** Credential-free deterministic status output for built Electron E2E runs. */
export const testSetupProbe: SetupProbe = async ({ command, args }) => {
  if (args.includes("--list-models")) {
    return { code: 0, stdout: "No models available. Use /login", stderr: "", timedOut: false }
  }
  if (args[0] === "models" && args.includes("--json")) {
    return { code: 0, stdout: '{"models":[]}', stderr: "", timedOut: false }
  }
  if (command.includes("claude")) {
    return {
      code: 0,
      stdout: JSON.stringify({
        loggedIn: true,
        authMethod: "test subscription",
        subscriptionType: "Test",
      }),
      stderr: "",
      timedOut: false,
    }
  }
  if (command.includes("codex")) {
    return {
      code: 0,
      stdout: "Logged in using ChatGPT",
      stderr: "",
      timedOut: false,
    }
  }
  if (command.includes("opencode")) {
    return { code: 0, stdout: "[]\n", stderr: "", timedOut: false }
  }
  if (command.includes("agy")) {
    return {
      code: 0,
      stdout: "Fetching available models...\ntest-model\tTest Model\n",
      stderr: "",
      timedOut: false,
    }
  }
  return {
    code: 0,
    stdout: JSON.stringify({
      hosts: {
        "github.com": [{ active: true, state: "success", login: "pi-lab-test" }],
      },
    }),
    stderr: "",
    timedOut: false,
  }
}

/**
 * The test-mode setup probe: executables in `standInDir` (a test's stand-in
 * CLIs) run for real, so a test can sign one in or out; every other command
 * gets {@link testSetupProbe}'s canned answer, so no real CLI's status runs.
 */
export function createTestSetupProbe(standInDir: string | null): SetupProbe {
  if (standInDir === null) return testSetupProbe
  const prefix = join(standInDir, "/")
  return (input) =>
    input.command.startsWith(prefix) ? liveSetupProbe(input) : testSetupProbe(input)
}
