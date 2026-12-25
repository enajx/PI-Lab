import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, test } from "vitest"
import { applyReset, approveReset, resetBackups } from "./resetApp"

test("a confirmed reset moves only app state across separate data and profile roots, once", ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), "reset-profile-"))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const data = join(root, "data")
  const profile = join(root, "profile")
  mkdirSync(data)
  mkdirSync(profile)
  writeFileSync(join(data, "devices.json"), "trusted devices")
  writeFileSync(join(profile, "machines.json"), "connections")
  writeFileSync(join(profile, "notes.md"), "user file")
  let stopped = 0
  const stop = () => {
    stopped++
  }
  const flag = approveReset(data, profile)
  applyReset(data, profile, [], stop)
  expect(stopped).toBe(0)
  applyReset(data, profile, [flag], stop)
  expect(stopped).toBe(1)
  writeFileSync(join(data, "devices.json"), "new devices")
  applyReset(data, profile, [flag], stop)
  expect(stopped).toBe(1)
  expect(readFileSync(join(data, "devices.json"), "utf8")).toBe("new devices")
  expect(readFileSync(join(profile, "notes.md"), "utf8")).toBe("user file")
  const [dataBackup, profileBackup] = resetBackups(data, profile)
  if (!dataBackup || !profileBackup) throw new Error("Missing separate backup paths")
  for (const backup of [dataBackup, profileBackup]) {
    expect(statSync(backup).mode & 0o077).toBe(0)
  }
  const id = flag.slice(flag.indexOf("=") + 1)
  expect(readFileSync(join(dataBackup, id, "devices.json"), "utf8")).toBe("trusted devices")
  expect(readFileSync(join(profileBackup, id, "machines.json"), "utf8")).toBe("connections")
})

test("a failed work check cancels a reset without touching the profile or retrying later", ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), "reset-profile-"))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(join(root, "machines.json"), "connections")
  const flag = approveReset(root, root)
  expect(() =>
    applyReset(root, root, [flag], () => {
      throw new Error("Busy")
    }),
  ).toThrow("Busy")
  applyReset(root, root, [flag], () => {
    throw new Error("Should not run")
  })
  expect(readFileSync(join(root, "machines.json"), "utf8")).toBe("connections")
})
