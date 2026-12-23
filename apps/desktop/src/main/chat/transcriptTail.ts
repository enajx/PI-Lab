import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs"

/** Largest read per call, so a long transcript is read in steps. */
const CHUNK_BYTES = 1 << 20

/**
 * Reads the complete lines appended to a file since the last read, keeping a
 * byte offset and any trailing partial line. A file that got shorter was
 * replaced: it is read again from the start (`reset` is true).
 */
export class TranscriptTail {
  readonly path: string
  #offset = 0
  #partial = Buffer.alloc(0)

  constructor(path: string) {
    this.path = path
  }

  /** Only the recorder skips the structured prefix. Terminal views still read the entire file. */
  skipRecordedPrefix(bytes: number): void {
    this.#offset = bytes
  }

  /** New complete lines; `reset` when the file was replaced and read from the start. */
  read(): { lines: string[]; reset: boolean } {
    if (!existsSync(this.path)) return { lines: [], reset: false }
    const size = statSync(this.path).size
    let reset = false
    if (size < this.#offset) {
      this.#offset = 0
      this.#partial = Buffer.alloc(0)
      reset = true
    }
    if (size === this.#offset) return { lines: [], reset }
    const lines: string[] = []
    const fd = openSync(this.path, "r")
    try {
      while (this.#offset < size) {
        const length = Math.min(CHUNK_BYTES, size - this.#offset)
        const chunk = Buffer.alloc(length)
        const read = readSync(fd, chunk, 0, length, this.#offset)
        if (read === 0) break
        this.#offset += read
        let data = Buffer.concat([this.#partial, chunk.subarray(0, read)])
        let newline = data.indexOf(0x0a)
        while (newline >= 0) {
          lines.push(data.subarray(0, newline).toString("utf8"))
          data = data.subarray(newline + 1)
          newline = data.indexOf(0x0a)
        }
        this.#partial = Buffer.from(data)
      }
    } finally {
      closeSync(fd)
    }
    return { lines, reset }
  }
}
