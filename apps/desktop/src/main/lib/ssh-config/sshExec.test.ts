import { execFileSync, spawnSync } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { describe, expect, test, vi } from "vitest"
import { buildSshProbeArgs, liveSshExec } from "./sshExec"

describe("SSH probe connection", () => {
  test("preserves the alias and passes manual overrides before the option terminator", () => {
    const args = buildSshProbeArgs({ host: "gpu", hostname: "10.0.0.5", user: "alice", port: 2222 })
    expect(args.slice(-9, -1)).toEqual([
      "-o",
      "Hostname=10.0.0.5",
      "-l",
      "alice",
      "-p",
      "2222",
      "--",
      "gpu",
    ])
    expect(() =>
      buildSshProbeArgs({ host: " -V ", hostname: null, user: null, port: null }),
    ).toThrow()
  })

  test.skipIf(spawnSync("ssh", ["-V"]).error !== undefined)(
    "OpenSSH reads overrides without connecting",
    () => {
      const output = execFileSync(
        "ssh",
        [
          "-G",
          "-F",
          "/dev/null",
          ...buildSshProbeArgs({
            host: "gpu",
            hostname: "10.0.0.5",
            user: "alice",
            port: 2222,
          }),
        ],
        { encoding: "utf8" },
      )
      expect(output).toContain("hostname 10.0.0.5\n")
      expect(output).toContain("user alice\n")
      expect(output).toContain("port 2222\n")
    },
  )
})

test.each([
  {
    sinfo: "sinfo() { printf '%s\\n' 'node01|idle' 'node01|idle' 'node02|down*'; }",
    expected: {
      slurm: {
        nodeStates: [
          { state: "down*", count: 1 },
          { state: "idle", count: 1 },
        ],
      },
      gpus: undefined,
    },
  },
  {
    sinfo: "sinfo() { return 1; }",
    expected: { slurm: { nodeStates: null }, gpus: undefined },
  },
  {
    sinfo: "sinfo() { return 0; }",
    expected: { slurm: { nodeStates: [] }, gpus: undefined },
  },
  {
    sinfo: "",
    expected: { slurm: undefined, gpus: [] },
  },
])("probes local SSH fixtures with scheduler command: $sinfo", async ({ sinfo, expected }) => {
  const dir = await mkdtemp(join(tmpdir(), "pi-lab-ssh-probe-"))
  await writeFile(
    join(dir, "ssh"),
    `#!/bin/sh
while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do shift; done
[ "$2" = "fixture" ] || exit 2
PATH=/nonexistent
echo 'login banner'
uptime() { echo 'fixture uptime'; }
${sinfo}
eval "$3"
`,
    { mode: 0o700 },
  )
  vi.stubEnv("PATH", [dir, process.env.PATH].join(delimiter))
  try {
    await expect(
      liveSshExec({ host: "fixture", hostname: null, user: null, port: null }),
    ).resolves.toMatchObject({ ok: true, detail: "fixture uptime", ...expected })
  } finally {
    vi.unstubAllEnvs()
    await rm(dir, { recursive: true, force: true })
  }
})
