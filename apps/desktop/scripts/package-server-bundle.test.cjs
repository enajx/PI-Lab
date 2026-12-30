const assert = require("node:assert/strict")
const { appendFileSync, cpSync, mkdtempSync, rmSync } = require("node:fs")
const { test } = require("node:test")
const { tmpdir } = require("node:os")
const { join } = require("node:path")
const { checkPtyTermiosPrebuild } = require("./package-server-bundle.cjs")

const PTY_TERMIOS = join(__dirname, "..", "..", "..", "packages", "pty-termios")

test("the committed Linux build of pty-termios belongs to its source", () => {
  checkPtyTermiosPrebuild(PTY_TERMIOS)
})

test("a changed pty-termios source without a new Linux build is refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-lab-termios-"))
  try {
    for (const folder of ["src", "prebuilds"]) {
      cpSync(join(PTY_TERMIOS, folder), join(dir, folder), { recursive: true })
    }
    appendFileSync(join(dir, "src", "termios.c"), "\n")
    assert.throws(() => checkPtyTermiosPrebuild(dir), /changed since its Linux build/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
