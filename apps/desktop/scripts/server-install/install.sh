#!/bin/sh
# PI Lab server installer (macOS, Linux). Installs the server bundle for machines
# that run PI Lab without the desktop app, and starts it as a service of the user:
# a launchd agent on macOS, a systemd user service on Linux.
#
#   install.sh [--version <v>] [--from-file <tar.gz>] [--data-dir <dir>]
#              [--prefix <dir>] [--label <service name>] [--no-launchd]
#
#   --version     the release to download from GitHub (default: the latest Stable release)
#   --from-file   install this bundle instead of downloading; its SHA-256 is checked
#                 against the `.sha256` file next to it
#   --data-dir    PI Lab's data folder (default: $HOME/.pi-lab)
#   --prefix      where the server program goes (default: $HOME/.pi-lab/server)
#   --label       service name (default: com.pi-lab.server, on Linux pi-lab-server)
#   --no-launchd  start the server as a detached process instead (tests)
#
# Linux needs x86-64, systemd and glibc 2.34 or newer (Ubuntu 22.04, Debian 12).
#
# Layout: <prefix>/versions/<version>/ (unpacked bundles: the current and the
# previous version are kept, and any other version a process still runs from,
# such as a PTY daemon that keeps its terminals; a later install deletes it once
# none does), <prefix>/current and <prefix>/previous (symlinks),
# <prefix>/failed-versions (versions that did not start, one per line).
#
# The new server must write `server.json` within PI_LAB_INSTALL_START_TIMEOUT
# seconds (default 120). If it does not, the previous version is put back,
# with the database copy the new server made before its migrations
# (`local.db.pre-<build>`), and the installer exits 1. A version listed in
# `failed-versions` is not installed again. One install runs at a time per
# prefix (`<prefix>/install.lock`).
#
# On success the last line of stdout is JSON: version, build, pid, and startsAtBoot
# (false on Linux when lingering could not be turned on: the server then stops
# when the user's last session there ends).
#
# Exit codes: 0 installed and listening; 1 failed; 2 usage; 3 a PI Lab desktop
# app server already serves the data folder (PI Lab uses that server); 4 the
# version did not start before (listed in `failed-versions`); 5 another install
# runs on this prefix.
set -eu

RELEASES="https://github.com/enajx/PI-Lab/releases"
case "$(uname -s)" in
  Linux) DEFAULT_LABEL="pi-lab-server" ;;
  *) DEFAULT_LABEL="com.pi-lab.server" ;;
esac
# The oldest glibc the bundled SQLite runs on.
MIN_GLIBC_MINOR=34

version=""
from_file=""
data_dir="$HOME/.pi-lab"
prefix="$HOME/.pi-lab/server"
label="$DEFAULT_LABEL"
use_launchd=1
start_timeout="${PI_LAB_INSTALL_START_TIMEOUT:-120}"

say() { echo "pi-lab install: $*" >&2; }
die() {
  say "$*"
  exit 1
}
usage() {
  sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 2
}

while [ $# -gt 0 ]; do
  case "$1" in
    --version | --from-file | --data-dir | --prefix | --label)
      [ $# -ge 2 ] || {
        say "$1 needs a value"
        usage
      }
      case "$1" in
        --version) version=$2 ;;
        --from-file) from_file=$2 ;;
        --data-dir) data_dir=$2 ;;
        --prefix) prefix=$2 ;;
        --label) label=$2 ;;
      esac
      shift 2
      ;;
    --no-launchd)
      use_launchd=0
      shift
      ;;
    -h | --help) usage ;;
    *)
      say "unknown option $1"
      usage
      ;;
  esac
done

system=$(uname -s)
case "$system" in
  Darwin) platform=darwin ;;
  Linux) platform=linux ;;
  *) die "$system is not supported; only macOS and Linux are" ;;
esac
case "$platform $(uname -m)" in
  "darwin arm64") arch=arm64 ;;
  *" x86_64") arch=x64 ;;
  "linux aarch64") die "Linux on ARM is not supported yet; PI Lab needs an x86-64 (Intel or AMD) machine" ;;
  *) die "unsupported processor $(uname -m)" ;;
esac
target="$platform-$arch"

if [ "$platform" = linux ]; then
  glibc=$(getconf GNU_LIBC_VERSION 2>/dev/null | awk '{ print $2 }' || true)
  [ -n "$glibc" ] || die "this Linux has no glibc (Alpine, for example); PI Lab needs glibc 2.$MIN_GLIBC_MINOR or newer"
  glibc_minor=${glibc#2.}
  glibc_minor=${glibc_minor%%.*}
  [ "$glibc_minor" -ge "$MIN_GLIBC_MINOR" ] 2>/dev/null ||
    die "this Linux has glibc $glibc; PI Lab needs 2.$MIN_GLIBC_MINOR or newer (Ubuntu 22.04, Debian 12)"
  if [ "$use_launchd" = 1 ]; then
    # An ssh command has no login session of its own, so name the user's service manager.
    export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
    [ -d /run/systemd/system ] || die "this Linux does not run systemd, which PI Lab needs"
    systemctl --user show-environment >/dev/null 2>&1 ||
      die "systemd's user services are not available for $(id -un) on this machine"
  fi
fi

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi |
    awk '{ print $1 }'
}

absolute() {
  case "$1" in
    /*) printf '%s' "${1%/}" ;;
    *) printf '%s/%s' "$PWD" "${1%/}" ;;
  esac
}
prefix=$(absolute "$prefix")
data_dir=$(absolute "$data_dir")

# Tests must never touch the real install, data folder or launchd agent.
if [ "${PI_LAB_TEST_MODE:-}" = "1" ]; then
  [ "$use_launchd" = 0 ] || [ "$label" != "$DEFAULT_LABEL" ] ||
    die "test mode needs --no-launchd or a test --label"
  [ "$prefix" != "$HOME/.pi-lab/server" ] && [ "$data_dir" != "$HOME/.pi-lab" ] ||
    die "test mode needs --prefix and --data-dir"
fi

mkdir -p "$prefix/versions" "$data_dir"
# Linux homes are often readable by the machine's other users.
[ "$platform" = darwin ] || chmod 700 "$data_dir"
prefix=$(cd "$prefix" && pwd -P)
data_dir=$(cd "$data_dir" && pwd -P)

# One install at a time: the server's daily self-update and the app's update can overlap.
# The lock holds the pid of its install; a lock whose install no longer runs
# (killed, or the Mac restarted) is taken over.
lock="$prefix/install.lock"
if ! mkdir "$lock" 2>/dev/null; then
  holder=$(cat "$lock/pid" 2>/dev/null || true)
  if [ -n "$holder" ] && kill -0 "$holder" 2>/dev/null; then
    say "another install (pid $holder) runs on $prefix; wait for it, or delete $lock if it is not an install"
    exit 5
  fi
  say "taking over the lock of an install that no longer runs ($lock)"
  rm -rf "$lock"
  mkdir "$lock" || { say "another install took $lock first"; exit 5; }
fi
echo "$$" > "$lock/pid"
work=""
trap 'rm -rf "$work" "$lock"' EXIT
work=$(mktemp -d "$prefix/.install.XXXXXX")

# 1. The bundle and its SHA-256.
if [ -n "$from_file" ]; then
  [ -f "$from_file" ] || die "no file $from_file"
  tarball=$from_file
  sum_file="$from_file.sha256"
  [ -f "$sum_file" ] || die "no $sum_file next to the bundle"
else
  if [ -z "$version" ]; then
    latest=$(curl -fsSLI -o /dev/null -w '%{url_effective}' "$RELEASES/latest") ||
      die "could not find the latest release"
    version=${latest##*/v}
  fi
  name="pi-lab-server-$version-$target.tar.gz"
  say "downloading $name"
  tarball="$work/$name"
  sum_file="$tarball.sha256"
  curl -fsSL -o "$tarball" "$RELEASES/download/v$version/$name" || die "download of $name failed"
  curl -fsSL -o "$sum_file" "$RELEASES/download/v$version/$name.sha256" ||
    die "download of $name.sha256 failed"
fi
expected=$(awk 'NR == 1 { print $1 }' "$sum_file")
actual=$(sha256 "$tarball")
case "$expected" in
  [0-9a-f]*) [ ${#expected} -eq 64 ] || die "$sum_file holds no SHA-256 sum" ;;
  *) die "$sum_file holds no SHA-256 sum" ;;
esac
[ "$actual" = "$expected" ] || die "SHA-256 of $tarball is $actual, expected $expected"

# 2. Unpack and read the bundle's identity.
mkdir "$work/unpacked"
tar -xzf "$tarball" -C "$work/unpacked"
set -- "$work"/unpacked/pi-lab-server-*
[ $# -eq 1 ] && [ -f "$1/bundle.json" ] || die "$tarball is not a PI Lab server bundle"
bundle=$1
json_field() { sed -n "s/.*\"$1\": *\"\\([^\"]*\\)\".*/\\1/p" "$2" | head -n 1; }
new_version=$(json_field version "$bundle/bundle.json")
new_build=$(json_field build "$bundle/bundle.json")
bundle_target="$(json_field platform "$bundle/bundle.json")-$(json_field arch "$bundle/bundle.json")"
[ -n "$new_version" ] && [ -n "$new_build" ] || die "$bundle/bundle.json is incomplete"
[ -z "$version" ] || [ "$version" = "$new_version" ] ||
  die "the bundle holds version $new_version, not $version"
[ "$bundle_target" = "$target" ] || die "the bundle is for $bundle_target, this machine is $target"
if [ -f "$prefix/failed-versions" ] && grep -qxF "$new_version" "$prefix/failed-versions"; then
  say "version $new_version did not start before, so it is not installed again; to try it anyway, delete its line from $prefix/failed-versions"
  exit 4
fi

# 3. The server that runs on this data folder now.
discovery="$data_dir/server.json"
server_pid() {
  [ -f "$discovery" ] || return 0
  sed -n 's/.*"pid":\([0-9]*\).*/\1/p' "$discovery" | head -n 1
}
server_build() {
  [ -f "$discovery" ] || return 0
  json_field build "$discovery"
}
alive() { [ -n "$1" ] && kill -0 "$1" 2>/dev/null; }
old_pid=""
pid=$(server_pid)
if alive "$pid"; then
  command=$(ps -p "$pid" -o command= || true)
  case "$command" in
    "$prefix"/versions/*) old_pid=$pid ;;
    */out/main/server.js*)
      say "a PI Lab app server (pid $pid) already serves $data_dir; PI Lab uses that server"
      exit 3
      ;;
  esac
fi

uid=$(id -u)
plist="$HOME/Library/LaunchAgents/$label.plist"
unit="$HOME/.config/systemd/user/$label.service"

# The pid in server.json when it is a server of this install (never another process).
our_server_pid() {
  candidate=$(server_pid)
  alive "$candidate" || return 0
  case "$(ps -p "$candidate" -o command= || true)" in
    "$prefix"/versions/*) echo "$candidate" ;;
  esac
}

# Stop the service (unless --no-launchd) and the server process $1, or this install's server.
stop_server() {
  if [ "$use_launchd" = 1 ]; then
    if [ "$platform" = linux ]; then
      systemctl --user stop "$label.service" 2>/dev/null || true
    else
      launchctl bootout "gui/$uid/$label" 2>/dev/null || true
    fi
  fi
  stop_pid=$1
  if [ -z "$stop_pid" ]; then stop_pid=$(our_server_pid); fi
  alive "$stop_pid" || return 0
  kill -TERM "$stop_pid" 2>/dev/null || true
  waited=0
  while alive "$stop_pid" && [ $waited -lt 100 ]; do
    sleep 0.1
    waited=$((waited + 1))
  done
  if alive "$stop_pid"; then kill -KILL "$stop_pid" 2>/dev/null || true; fi
}

# Whether a process runs from the version folder $1 (its command line names a
# file in it): a PTY daemon there keeps terminals, so the folder must stay.
# The process list is read first, so the check itself is not in it. When the
# list cannot be read, the folder counts as in use and is kept.
in_use() {
  processes=$(ps -axww -o command=) || return 0
  case "$processes" in
    *"$1/"*) return 0 ;;
  esac
  return 1
}

# Delete the version folder $1, or keep it while a process runs from it.
remove_version() {
  if in_use "$1"; then
    say "kept ${1#"$prefix"/}: a process (a PTY daemon with its terminals) may still run from it; a later install deletes it"
  else
    rm -rf "$1"
  fi
}

# Replace a symlink in one rename, so `current` always names a version.
set_link() {
  ln -s "$2" "$prefix/$1.new"
  "$prefix/versions/$new_version/node/bin/node" -e \
    'require("node:fs").renameSync(process.argv[1], process.argv[2])' \
    "$prefix/$1.new" "$prefix/$1"
}

xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }

# A quoted word of a systemd unit file ($1), with its specifiers and escapes turned off.
unit_word() { printf '"%s"' "$(printf '%s' "$1" | sed -e 's/[\\"]/\\&/g' -e 's/%/%%/g')"; }

# Write the systemd user service and start it.
#   KillMode=process    stopping the server (at every update) must leave the PTY
#                       daemon with its terminals and agents running; systemd's
#                       default ends every process the service started.
#   OOMPolicy=continue  an agent's process that runs out of memory must not stop the server.
#   TasksMax=infinity   the user's limits count, not a smaller one for this service.
# Like start_server: says why and returns 1 when it fails.
start_systemd() {
  test_mode=""
  [ -z "${PI_LAB_TEST_MODE:-}" ] || test_mode="Environment=PI_LAB_TEST_MODE=$PI_LAB_TEST_MODE"
  mkdir -p "$(dirname "$unit")" || return 1
  cat >"$unit" <<EOF || return 1
[Unit]
Description=PI Lab server

[Service]
ExecStart=$(unit_word "$launcher" | sed 's/\$/$$/g') serve
Environment=$(unit_word "PI_LAB_DATA_DIR=$data_dir")
Environment=$(unit_word "PI_LAB_SERVER_LABEL=$label")
Environment=$(unit_word "SHELL=${SHELL:-/bin/bash}")
$test_mode
StandardOutput=append:$(printf '%s' "$data_dir/server.log" | sed 's/%/%%/g')
StandardError=inherit
Restart=on-failure
RestartSec=5
TimeoutStopSec=20
KillMode=process
OOMPolicy=continue
TasksMax=infinity

[Install]
WantedBy=default.target
EOF
  systemctl --user daemon-reload || { say "systemd could not read $unit"; return 1; }
  systemctl --user enable "$label.service" 2>/dev/null || { say "systemd could not enable $label"; return 1; }
  systemctl --user restart "$label.service" || { say "systemd could not start $label"; return 1; }
}

# Start the server of `current`. Returns 1 when the service manager refuses, so
# the caller can roll back: the old server is stopped by then.
start_server() {
  rm -f "$data_dir/server-error.json"
  launcher="$prefix/current/bin/pi-lab-server"
  if [ "$use_launchd" = 1 ] && [ "$platform" = linux ]; then
    started_pid=""
    start_systemd || return 1
  elif [ "$use_launchd" = 1 ]; then
    started_pid=""
    mkdir -p "$(dirname "$plist")" || return 1
    cat >"$plist" <<EOF || return 1
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$(xml "$label")</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml "$launcher")</string>
    <string>serve</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PI_LAB_DATA_DIR</key><string>$(xml "$data_dir")</string>
    <key>PI_LAB_SERVER_LABEL</key><string>$(xml "$label")</string>
    <key>PATH</key><string>/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin</string>
    <key>HOME</key><string>$(xml "$HOME")</string>
    <key>SHELL</key><string>$(xml "${SHELL:-/bin/zsh}")</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>$(xml "$data_dir/server.log")</string>
  <key>StandardErrorPath</key><string>$(xml "$data_dir/server.log")</string>
</dict>
</plist>
EOF
    launchctl bootout "gui/$uid/$label" 2>/dev/null || true
    launchctl bootstrap "gui/$uid" "$plist" || { say "launchctl bootstrap of $plist failed"; return 1; }
  else
    PI_LAB_DATA_DIR="$data_dir" PI_LAB_SERVER_LABEL="" \
      nohup "$launcher" serve >>"$data_dir/server.log" 2>&1 </dev/null &
    started_pid=$!
  fi
}

# Wait until a server of build $1 (not $old_pid) lists itself in server.json.
wait_for_server() {
  deadline=$(($(date +%s) + start_timeout))
  while [ "$(date +%s)" -le "$deadline" ]; do
    if [ -s "$data_dir/server-error.json" ]; then
      say "the server reported: $(cat "$data_dir/server-error.json")"
      return 1
    fi
    pid=$(server_pid)
    if [ "$pid" != "$old_pid" ] && alive "$pid" && [ "$(server_build)" = "$1" ]; then
      return 0
    fi
    if [ -n "$started_pid" ] && ! alive "$started_pid"; then
      say "the server exited while starting; see $data_dir/server.log"
      return 1
    fi
    sleep 0.2
  done
  say "the server did not start within $start_timeout s; see $data_dir/server.log"
  return 1
}

# 4. Put the new version in place and switch `current`.
previous_target=""
if [ -L "$prefix/current" ]; then previous_target=$(readlink "$prefix/current"); fi
stop_server "$old_pid"
old_pid=""
if [ -d "$prefix/versions/$new_version" ] && in_use "$prefix/versions/$new_version"; then
  # The same version again: a process runs from its folder, which has the same files.
  say "keeping versions/$new_version as it is: a process still runs from it"
else
  rm -rf "$prefix/versions/$new_version"
  mv "$bundle" "$prefix/versions/$new_version"
fi
set_link current "versions/$new_version"
if [ -n "$previous_target" ] && [ "$previous_target" != "versions/$new_version" ]; then
  set_link previous "$previous_target"
fi

# 5. Start it, or roll back to the previous version.
# A database copy of this build from an earlier install is moved aside: only a
# copy the new server makes now may be restored on a rollback.
copy="$data_dir/local.db.pre-$new_build"
if [ -f "$copy" ]; then mv -f "$copy" "$data_dir/local.db.stale-pre-$new_build"; fi
if ! { start_server && wait_for_server "$new_build"; }; then
  echo "$new_version" >>"$prefix/failed-versions"
  if [ -z "$previous_target" ] || [ "$previous_target" = "versions/$new_version" ] ||
    [ ! -d "$prefix/$previous_target" ]; then
    stop_server "$started_pid"
    die "version $new_version did not start and there is no previous version to go back to"
  fi
  say "version $new_version did not start; going back to $previous_target"
  stop_server "$started_pid"
  if [ -f "$copy" ]; then
    for suffix in "" -wal -shm; do
      if [ -f "$data_dir/local.db$suffix" ]; then
        mv -f "$data_dir/local.db$suffix" "$data_dir/local.db.failed-$new_build$suffix"
      fi
    done
    cp "$copy" "$data_dir/local.db"
    say "restored the database copied before the migrations of $new_version"
  fi
  set_link current "$previous_target"
  rm -f "$prefix/previous"
  remove_version "$prefix/versions/$new_version"
  previous_build=$(json_field build "$prefix/$previous_target/bundle.json")
  { start_server && wait_for_server "$previous_build"; } || die "the previous version did not start either"
  die "version $new_version did not start; $previous_target runs again"
fi

# 6. Keep the current and the previous version, and any version a process runs from.
keep_previous=""
if [ -L "$prefix/previous" ]; then keep_previous=$(readlink "$prefix/previous"); fi
for dir in "$prefix"/versions/*; do
  [ -d "$dir" ] || continue
  relative="versions/${dir##*/}"
  [ "$relative" = "versions/$new_version" ] || [ "$relative" = "$keep_previous" ] ||
    remove_version "$dir"
done

# 7. Linux: lingering starts the user's services at boot and keeps them after logout.
starts_at_boot=true
if [ "$platform" = linux ] && [ "$use_launchd" = 1 ]; then
  user=$(id -un)
  loginctl --no-ask-password enable-linger "$user" 2>/dev/null || true
  if [ "$(loginctl show-user "$user" -p Linger --value 2>/dev/null || true)" != yes ]; then
    starts_at_boot=false
    say "warning: the server stops when you log out of this machine, and does not start at boot; to change that, run: sudo loginctl enable-linger $user"
  fi
fi

say "PI Lab server $new_version runs (pid $(server_pid)), data folder $data_dir"
printf '{"version":"%s","build":"%s","pid":%s,"startsAtBoot":%s}\n' \
  "$new_version" "$new_build" "$(server_pid)" "$starts_at_boot"
