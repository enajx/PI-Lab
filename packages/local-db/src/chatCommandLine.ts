/** Use the same command for Codex event matching, display and search. Other programs also use -c. */
export function chatCommandLine(command: readonly unknown[]): string {
  const [program, flag, script] = command
  if (
    command.length === 3 &&
    typeof program === "string" &&
    /(?:^|[\\/])(?:bash|dash|fish|ksh|sh|zsh)(?:\.exe)?$/.test(program) &&
    (flag === "-lc" || flag === "-c") &&
    typeof script === "string"
  )
    return script
  return command.filter((part) => typeof part === "string").join(" ")
}
