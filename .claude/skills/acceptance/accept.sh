#!/usr/bin/env bash
# A throwaway Modbench instance, headless: up <game|folder> [--source] [--game-folder] [--hashes <folder>] | call <dir> <tool> [json] | tools <dir> | down <dir> | seed <game>
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$here/../validate/slot.sh"
runs_prefix="${SLOT_ACCEPT_PREFIX:-/tmp/modbench-accept.}"
root="$(git -C "$here" rev-parse --show-toplevel)"
state="${MODBENCH_ACCEPT_HOME:-$HOME/.local/share/modbench-accept}"
mkdir -p "$state"

games="fallout skyrim starfield"

game_of() { case " $games " in *" $1 "*) echo "$1";; esac; }

usage() {
  echo "usage: accept.sh up <fallout|skyrim|starfield|instance folder> [--source] [--game-folder] [--hashes <instance folder>] | call <dir> <tool> [json] | tools <dir> | down <dir> | seed <fallout|skyrim|starfield>" >&2
  exit 2
}

live_runs() {
  for d in "$runs_prefix"*; do
    [ -n "$(run_pids "$d")" ] && echo "$d"
  done
  return 0
}

free_port() { python3 -I -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])'; }

free_display() {
  local n=120
  while [ -e "/tmp/.X11-unix/X$n" ] || [ -e "/tmp/.X$n-lock" ]; do n=$((n + 1)); done
  echo "$n"
}

ready() { python3 -I "$here/mcp.py" "$1" call select_rows '{"sql":"SELECT 1 AS one"}' >/dev/null 2>&1; }

# Per game: its Steam folder, the mod whose source gets the records, that mod's plugin, and a path in a vanilla archive.
game_facts() {
  case "$1" in
    fallout) echo 'Fallout 4|MB-DEV Conflict A|MBDevConflictA.esp|Weapons\HandMade\Grips\HandMadePistolGrip.nif';;
    skyrim) echo 'Skyrim Special Edition|MB-DEV Conflict A|MBDevConflictA.esp|Clutter\Bucket01.nif';;
    starfield) echo 'Starfield|MB-DEV SF Conflict A|MBDevSFConflictA.esp|ErrorIcon.nif';;
  esac
}

call_tool() { python3 -I "$here/mcp.py" "$1" call "$2" "$3"; }

shape_source() {
  local dir="$1" port="$2" facts="$3" mod plugin vanilla
  IFS='|' read -r _ mod plugin vanilla <<< "$facts"
  call_tool "$port" mod_version_in_git "$(python3 -I -c 'import json, sys
print(json.dumps({"argument": [{"name": sys.argv[1]}], "options": {"where": "NewRepository", "commit": True}}))' "$mod")" >/dev/null
  python3 -I "$here/name_files.py" "$dir/instance/source/$mod/plugin-source" "$plugin" "$vanilla"
  git -C "$dir/instance/source/$mod" add -A
  git -C "$dir/instance/source/$mod" -c user.name=accept -c user.email=accept@localhost commit -q -m "Records name files"
  call_tool "$port" instance_refresh '{}' >/dev/null
}

up() {
  local args=("$@") target="${1:-}" dir port display instance game source="" game_folder="" hashes="" facts=""
  [ -n "$target" ] || usage
  shift
  while [ $# -gt 0 ]; do
    case "$1" in
      --source) source=1;;
      --game-folder) game_folder=1;;
      --hashes) [ $# -gt 1 ] || usage; hashes="$(realpath "$2")"; shift;;
      *) usage;;
    esac
    shift
  done
  [ -z "$hashes" ] || [ -f "$hashes/hash-index/hashes.jsonl" ] || { echo "refused: no hash index in $hashes" >&2; exit 1; }
  game="$(game_of "$target")"
  [ -n "$game" ] || [ -d "$target" ] || { echo "refused: not a game ($games) or an instance folder: $target" >&2; exit 1; }
  local others; others="$(live_runs)"
  [ -n "$others" ] && { echo "refused: a run is already up: $others" >&2; exit 1; }
  [ -f "$root/modbench/out/extension.js" ] && [ -x "$root/modbench/backend/MEditService.Http" ] || {
    echo "refused: build first, in modbench/ through slot-run: npm run build, npm run build:backend" >&2; exit 1; }
  [ -n "${BUILD_SLOT_HELD:-}" ] || SLOT_KEEP_SCOPE=1 exec bash "$here/../validate/slot-run.sh" bash "$here/accept.sh" up "${args[@]}"

  dir="$(mktemp -d "${runs_prefix}XXXX")"
  instance="$dir/instance"
  if [ -n "$game" ]; then
    local fixture; fixture="DevList$(tr '[:lower:]' '[:upper:]' <<< "${game:0:1}")${game:1}"
    mkdir -p "$instance" && (cd "$root/$fixture" && git ls-files -z | xargs -0 cp --parents -t "$instance")
  else
    # Modbench replaces a file whole, so a linked download is never written through.
    rsync -a --exclude=/downloads "$target/" "$instance/"
    [ ! -d "$target/downloads" ] || cp -al "$target/downloads" "$instance/downloads"
  fi
  if [ -n "$hashes" ]; then
    mkdir -p "$instance/hash-index"
    python3 -I -c 'import json, sys
source, instance = sys.argv[1] + "/", sys.argv[2] + "/"
for line in open(source + "hash-index/hashes.jsonl", encoding="utf-8"):
    try:
        fields = json.loads(line)
    except ValueError:
        continue
    if isinstance(fields, list) and fields[:1] == ["downloadedFile"] and fields[1].startswith(source + "downloads/"):
        print(json.dumps([fields[0], instance + fields[1][len(source):], *fields[2:]], ensure_ascii=False, separators=(",", ":")))' \
      "$hashes" "$instance" >> "$instance/hash-index/hashes.jsonl"
  fi
  if [ -n "$source$game_folder" ]; then
    [ -n "$game" ] || { echo "refused: --source and --game-folder take a game, not a folder" >&2; exit 1; }
    facts="$(game_facts "$game")"
  fi
  if [ -n "$game_folder" ]; then
    local installed="$HOME/.steam/steam/steamapps/common/${facts%%|*}"
    [ -d "$installed" ] || { echo "refused: no game install at $installed" >&2; exit 1; }
    ln -s "$installed" "$instance/game"
    sed -i "s|^gameName=.*|&\ngamePath=@ByteArray($instance/game)|" "$instance/ModOrganizer.ini"
  fi
  mkdir -p "$instance/.vscode" "$instance/modbench" "$dir/user/User" "$dir/ext"
  if [ ! -f "$instance/modbench/index.duckdb" ] && [ -n "$game" ] && [ -f "$state/seed/$game/index.duckdb" ]; then
    cp "$state/seed/$game"/index.duckdb* "$instance/modbench/"
  fi

  port="$(free_port)"
  echo "$port" > "$dir/port"
  python3 -I -c 'import json, sys
print(json.dumps({"modbench.agent.port": int(sys.argv[1])}))' "$port" > "$instance/.vscode/settings.json"
  # Modbench loads nothing in Restricted Mode, and a headless window cannot answer the trust prompt.
  printf '{"security.workspace.trust.enabled": false, "telemetry.telemetryLevel": "off", "update.mode": "none"}\n' \
    > "$dir/user/User/settings.json"

  display="$(free_display)"
  Xvfb ":$display" -screen 0 1280x1024x24 -nolisten tcp >/dev/null 2>&1 &
  stamp $! "$dir"
  # Electron leaves Xvfb for the desktop's compositor while a Wayland session is in its environment.
  # Git refuses a file:// submodule remote by default; a fixture's remote is a bare repository on disk.
  env -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE DISPLAY=":$display" \
    GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=protocol.file.allow GIT_CONFIG_VALUE_0=always setsid code \
    --extensionDevelopmentPath="$root/modbench" --user-data-dir "$dir/user" --extensions-dir "$dir/ext" \
    --disable-workspace-trust "$instance" > "$dir/code.log" 2>&1 &
  stamp $! "$dir"

  local waited=0
  until python3 -I "$here/mcp.py" "$port" tools >/dev/null 2>&1; do
    sleep 2; waited=$((waited + 2))
    [ "$waited" -ge 120 ] && { echo "MCP did not answer in 120s; see $dir/code.log" >&2; down "$dir"; exit 1; }
  done
  until ready "$port"; do
    sleep 5; waited=$((waited + 5))
    [ "$waited" -ge 900 ] && { echo "the index was not ready in 900s" >&2; down "$dir"; exit 1; }
  done
  for p in $(open_pids "$dir"); do stamp "$p" "$dir"; done
  [ -z "$source" ] || shape_source "$dir" "$port" "$facts"
  echo "DIR=$dir PORT=$port ready after ${waited}s"
}

stamp() { echo "$1 $(sed 's/.*) //' "/proc/$1/stat" 2>/dev/null | awk '{ print $20 }')" >> "$2/pids"; }

# The backend's command line does not name the folder; its open files do.
open_pids() {
  local p self=" $$ $PPID "
  for p in $(ls /proc | grep -E '^[0-9]+$'); do
    case "$self" in *" $p "*) continue;; esac
    if tr '\0' ' ' 2>/dev/null < "/proc/$p/cmdline" | grep -qF "$1/" || ls -l "/proc/$p/fd" 2>/dev/null | grep -qF "$1/"; then
      tr '\0' ' ' 2>/dev/null < "/proc/$p/cmdline" | grep -q "accept.sh" || echo "$p"
    fi
  done
}

wait_gone() {
  local seconds="$1" p i; shift
  for ((i = 0; i < seconds * 10; i++)); do
    local alive=""
    for p in "$@"; do [ -d "/proc/$p" ] && alive=1; done
    [ -z "$alive" ] && return 0
    sleep 0.1
  done
  return 1
}

down() {
  local dir="$1" keep="${2:-}" seed="$state/seed/${3:-}"
  case "$dir" in "$runs_prefix"*) ;; *) echo "refused: not a run folder: $dir" >&2; exit 1;; esac
  local pids; pids="$(open_pids "$dir") $(run_pids "$dir")"
  [ -n "${pids// /}" ] && kill $pids 2>/dev/null || true
  wait_gone 10 $pids || for p in $pids; do kill -9 "$p" 2>/dev/null || true; done
  wait_gone 10 $pids || { echo "still running after SIGKILL:$pids" >&2; exit 1; }
  local failed=0
  if [ "$keep" = "--keep-seed" ]; then
    mkdir -p "$seed" && rm -f "$seed"/index.duckdb* && cp "$dir"/instance/modbench/index.duckdb* "$seed/" || {
      failed=1;rm -rf "$seed" || true; echo "seed copy failed; no seed kept for ${seed##*/}" >&2; }
  fi
  rm -rf "$dir"
  echo "down: $dir"
  return "$failed"
}

port_of() { cat "$1/port"; }

case "${1:-}" in
  up) up "${@:2}" ;;
  down) down "${@:2}" ;;
  tools) python3 -I "$here/mcp.py" "$(port_of "$2")" tools ;;
  call) python3 -I "$here/mcp.py" "$(port_of "$2")" call "$3" "${4:-{\}}" ;;
  seed)
    [ -n "$(game_of "${2:-}")" ] || usage
    rm -rf "$state/seed/$2"
    line="$(up "$2" | tail -1)"; dir="${line#DIR=}"; dir="${dir%% *}"
    down "$dir" --keep-seed "$2"
    echo "seeded: $state/seed/$2" ;;
  *) usage ;;
esac
