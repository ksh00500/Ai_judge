#!/usr/bin/env bash
set +x
set -euo pipefail
cd "$(dirname "$0")"
umask 077

mode=${1:-}
if (( $# > 1 )) || [[ "$mode" != '' && "$mode" != --stdin && "$mode" != --recover ]]; then
  printf '%s\n' 'Usage: set-openai.sh [--stdin|--recover]' >&2
  exit 2
fi

settings=./secrets/openai.env
pending=./secrets/.openai-rotation
compose=(docker compose --profile openai)

active_worker() {
  "${compose[@]}" ps --status running --no-trunc -q worker
}

start_worker() {
  "${compose[@]}" up -d --no-deps --no-build --force-recreate worker >/dev/null 2>&1 || return 1
  local active attempt
  for (( attempt=0; attempt<20; attempt++ )); do
    active=$(active_worker) || return 1
    if [[ "$active" =~ ^[a-f0-9]{12,64}$ ]] &&
       [[ "$(docker inspect --format '{{.RestartCount}}' "$active" 2>/dev/null)" == 0 ]] &&
       docker logs --tail 100 "$active" 2>/dev/null | grep -F 'AI Judge 공개형 평가 워커 기동 · openai' >/dev/null; then
      return 0
    fi
    sleep 1
  done
  return 1
}

clear_pending() {
  rm -f -- "$pending/previous.env" "$pending/next.env" "$pending/restore.env" "$pending/was-running" "$pending/switch-started"
  rmdir -- "$pending"
}

restore_previous() {
  if [[ ! -f "$pending/switch-started" ]]; then
    clear_pending
    return
  fi
  local previous_state
  previous_state=$(<"$pending/was-running") || return 1
  [[ "$previous_state" == true || "$previous_state" == false ]] || return 1
  cp -- "$pending/previous.env" "$pending/restore.env" && chmod 600 -- "$pending/restore.env" &&
    mv -T -- "$pending/restore.env" "$settings" || return 1
  if [[ "$previous_state" == true ]]; then
    start_worker || return 1
  else
    "${compose[@]}" stop worker >/dev/null 2>&1 || return 1
  fi
  # The live state has converged. Remove the marker before deleting recovery files.
  rm -f -- "$pending/switch-started" || return 1
  clear_pending
}

handle_interruption() {
  local status=$?
  if [[ -f "$pending/switch-started" ]]; then
    if restore_previous; then
      printf '%s\n' 'The previous worker configuration has been restored.' >&2
    else
      printf '%s\n' 'Automatic recovery did not complete. The private recovery files were retained for --recover.' >&2
    fi
  elif [[ -d "$pending" ]]; then
    clear_pending || printf '%s\n' 'Private rotation files remain in the staging credentials directory.' >&2
  fi
  return "$status"
}

if [[ "$mode" == --stdin ]]; then
  IFS= read -r project
  IFS= read -r key
  project=${project%$'\r'}
  key=${key%$'\r'}
elif [[ "$mode" == '' ]]; then
  [[ -t 0 ]] || { printf '%s\n' 'Open an interactive SSH session.' >&2; exit 1; }
  read -r -p 'Previously verified OpenAI Project ID: ' project
  read -rs -p 'OpenAI API key (hidden): ' key
  printf '\n'
fi
if [[ "$mode" != --recover ]]; then
  [[ "$project" =~ ^proj_[a-zA-Z0-9_-]+$ ]] || { printf '%s\n' 'Invalid project ID.' >&2; exit 1; }
  actual=$(printf '%s' "$project" | sha256sum)
  expected=$(<verified-project.sha256)
  [[ "${actual%% *}" == "$expected" ]] || {
    printf '%s\n' 'Use the OpenAI project with previously confirmed input-token billing for this staging service.' >&2
    exit 1
  }
  [[ "$key" =~ ^sk-[a-zA-Z0-9_-]{20,}$ ]] || { printf '%s\n' 'Invalid key format.' >&2; exit 1; }
fi

[[ -d ./secrets && ! -L ./secrets && -f "$settings" && ! -L "$settings" && ! -L "$pending" &&
   ! -L ./secrets/.openai-rotation.lock ]] || {
  printf '%s\n' 'The initialized staging credentials directory is unavailable.' >&2
  exit 1
}
exec 9>./secrets/.openai-rotation.lock
flock -n 9 || { printf '%s\n' 'An OpenAI key update is already in progress.' >&2; exit 1; }
if [[ -d "$pending" ]]; then
  restore_previous || { printf '%s\n' 'Previous OpenAI worker recovery is still pending.' >&2; exit 1; }
fi
[[ "$mode" != --recover ]] || exit 0

active=$(active_worker) || { printf '%s\n' 'Unable to check the previous worker state.' >&2; exit 1; }
[[ -z "$active" || "$active" =~ ^[a-f0-9]{12,64}$ ]] || { printf '%s\n' 'Unexpected worker count.' >&2; exit 1; }
mkdir -m 700 -- "$pending"
trap handle_interruption EXIT
trap 'exit 130' HUP INT TERM
cp -- "$settings" "$pending/previous.env"
chmod 600 -- "$pending/previous.env"
if [[ -n "$active" ]]; then printf 'true\n'; else printf 'false\n'; fi > "$pending/was-running"
printf 'OPENAI_PROJECT_ID=%s\nOPENAI_API_KEY=%s\nAI_JUDGE_OPENAI_COUNT_VERIFIED=1\n' "$project" "$key" > "$pending/next.env"
unset key
: > "$pending/switch-started"
mv -T -- "$pending/next.env" "$settings"
start_worker || { printf '%s\n' 'The worker did not start with the proposed configuration.' >&2; exit 1; }
rm -f -- "$pending/switch-started"
clear_pending
printf '%s\n' 'The OpenAI staging worker started with the new configuration.'
