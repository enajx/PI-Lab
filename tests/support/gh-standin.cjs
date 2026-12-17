#!/usr/bin/env node
// A stand-in GitHub CLI for tests: no network, no real gh login. Copy it as `gh` into a folder
// on PATH; it keeps a fake repository's issues and labels in `gh-state.json` next to itself
// and appends each call's arguments (JSON) to `gh-calls.log` there.
// State: {"issues": {"<n>": {title, body, state: "OPEN"|"CLOSED", labels: [names],
// assignees: [logins], comments: [{author, body, createdAt}]}}, "labels": [names], "fail": msg?}
const { appendFileSync, readFileSync, writeFileSync } = require("node:fs")
const { join } = require("node:path")

const statePath = join(__dirname, "gh-state.json")
const args = process.argv.slice(2)
appendFileSync(join(__dirname, "gh-calls.log"), `${JSON.stringify(args)}\n`)
const state = JSON.parse(readFileSync(statePath, "utf8"))
const REPO = "https://github.com/example/repo"

function fail(message) {
  process.stderr.write(`${message}\n`)
  process.exit(1)
}
function save() {
  writeFileSync(statePath, JSON.stringify(state, null, 2))
}
/** Every value of a repeatable flag. */
function flags(name) {
  const values = []
  for (let i = 0; i < args.length; i += 1) if (args[i] === name) values.push(args[i + 1])
  return values
}
function flag(name) {
  return flags(name)[0]
}
function issue(number) {
  const found = state.issues[String(number)]
  if (!found)
    fail(`GraphQL: Could not resolve to an issue or pull request with the number of ${number}.`)
  return found
}
function render(number) {
  const it = issue(number)
  return {
    number: Number(number),
    title: it.title,
    body: it.body,
    state: it.state,
    url: `${REPO}/issues/${number}`,
    labels: it.labels.map((name) => ({ name })),
    assignees: it.assignees.map((login) => ({ login })),
    comments: (it.comments ?? []).map((comment) => ({
      author: { login: comment.author },
      body: comment.body,
      createdAt: comment.createdAt,
    })),
  }
}

if (state.fail) fail(state.fail)
const [group, command] = args
if (group === "issue" && command === "view") {
  process.stdout.write(JSON.stringify(render(args[2])))
} else if (group === "issue" && command === "list") {
  const wanted = flag("--state") ?? "open"
  const search = (flag("--search") ?? "").toLowerCase()
  const limit = Number(flag("--limit") ?? 30)
  const found = Object.keys(state.issues)
    .map(Number)
    .sort((a, b) => b - a)
    .filter((n) => wanted === "all" || state.issues[n].state.toLowerCase() === wanted)
    .filter((n) => !search || state.issues[n].title.toLowerCase().includes(search))
    .slice(0, limit)
    .map(render)
  process.stdout.write(JSON.stringify(found))
} else if (group === "issue" && command === "create") {
  const number = Math.max(0, ...Object.keys(state.issues).map(Number)) + 1
  state.issues[number] = {
    title: flag("--title"),
    body: flag("--body") ?? "",
    state: "OPEN",
    labels: [],
    assignees: [],
    comments: [],
  }
  save()
  process.stdout.write(`${REPO}/issues/${number}\n`)
} else if (group === "issue" && command === "edit") {
  const it = issue(args[2])
  for (const name of flags("--add-label")) {
    if (!state.labels.includes(name)) fail(`could not add label: '${name}' not found`)
  }
  for (const login of flags("--add-assignee")) {
    if (!(state.users ?? []).includes(login)) fail(`'${login}' not found`)
  }
  if (flag("--title") !== undefined) it.title = flag("--title")
  if (flag("--body") !== undefined) it.body = flag("--body")
  it.labels = it.labels.filter((name) => !flags("--remove-label").includes(name))
  it.labels.push(...flags("--add-label").filter((name) => !it.labels.includes(name)))
  it.assignees = it.assignees.filter((login) => !flags("--remove-assignee").includes(login))
  it.assignees.push(...flags("--add-assignee").filter((login) => !it.assignees.includes(login)))
  save()
  process.stdout.write(`${REPO}/issues/${args[2]}\n`)
} else if (group === "issue" && (command === "close" || command === "reopen")) {
  issue(args[2]).state = command === "close" ? "CLOSED" : "OPEN"
  save()
} else if (group === "label" && command === "list") {
  process.stdout.write(JSON.stringify(state.labels.map((name) => ({ name }))))
} else if (group === "label" && command === "create") {
  const name = args[args.length - 1]
  if (state.labels.includes(name)) fail(`label with name "${name}" already exists`)
  state.labels.push(name)
  save()
} else {
  fail(`stand-in gh: unsupported call: ${args.join(" ")}`)
}
