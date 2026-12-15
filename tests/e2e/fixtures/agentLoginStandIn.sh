#!/bin/sh
# Stand-in for the agent CLIs (claude, codex, agy, opencode) in agent-signin.spec.ts.
# It answers each CLI's status command from a file in $STAND_IN_STATE, and its
# login command asks for a code like a real login with a pasted code: the code
# "test-code" signs it in. Every login run appends its name and argv to
# $STAND_IN_STATE/logins. No real CLI, account or network.
name=$(basename "$0")
state="$STAND_IN_STATE/$name.signed-in"

login() {
  echo "$name $*" >> "$STAND_IN_STATE/logins"
  echo "Stand-in $name login. Open https://example.test/login in your browser."
  printf "Paste code here if prompted > "
  read -r code
  if [ "$code" = "test-code" ]; then
    touch "$state"
    echo "Login successful."
    exit 0
  fi
  echo "Invalid code."
  exit 1
}

case "$name $1 $2" in
  "claude auth status")
    if [ -f "$state" ]; then echo '{"loggedIn":true,"authMethod":"claude.ai"}'; exit 0; fi
    echo '{"loggedIn":false,"authMethod":"none"}'
    exit 1
    ;;
  "claude auth login") shift 2; login auth login "$@" ;;
  "codex login status")
    if [ -f "$state" ]; then echo "Logged in using ChatGPT"; exit 0; fi
    echo "Not logged in"
    exit 1
    ;;
  "codex login "*) shift 1; login login "$@" ;;
  "agy models "*)
    if [ -f "$state" ]; then printf 'stand-in-model\tStand-in Model\n'; exit 0; fi
    echo "Please sign in" >&2
    exit 1
    ;;
  "agy login "*) shift 1; login login "$@" ;;
  "opencode --version "*) echo "opencode v2.5.1" ;;
  "opencode auth list")
    if [ -f "$state" ]; then echo '[{"id":"stand-in","name":"Stand-in","connections":[]}]'; exit 0; fi
    echo "[]"
    ;;
  "opencode auth login") shift 2; login auth login "$@" ;;
  *)
    echo "stand-in $name: unexpected arguments: $*" >&2
    exit 2
    ;;
esac
