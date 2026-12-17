// Stand-in for one-shot runs of Claude Code (`claude ... -p <prompt>`) in the
// Tasks E2E tests. Never the real agent. It prints a fixed verdict:
// - a spec check prompt ("You check whether a TODO item"): ready when the
//   item's details hold an answer ("Answer:"), else one question;
// - a reviewer prompt ("You review an agent's work"): approve, with a note.
// Anything else exits with an error, so an unexpected prompt shows.

const args = process.argv.slice(2)
const prompt = args[args.indexOf("-p") + 1] ?? ""

if (prompt.startsWith("You check whether a TODO item")) {
  const verdict = prompt.includes("Answer:")
    ? { ready: true, questions: [] }
    : { ready: false, questions: ["How do we know it is done?"] }
  process.stdout.write(`Checked the item.\n${JSON.stringify(verdict)}\n`)
} else if (prompt.startsWith("You review an agent's work")) {
  process.stdout.write(
    `${JSON.stringify({ approve: true, note: "The work does what the item asks." })}\n`,
  )
} else {
  process.stderr.write(`Unexpected one-shot prompt: ${prompt.slice(0, 80)}\n`)
  process.exit(1)
}
