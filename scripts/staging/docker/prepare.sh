#!/bin/sh
set -eu
cd "$(dirname "$0")"
umask 077
case "${1:-}" in
  ''|--secrets-only|--retention-secrets) ;;
  *) exit 2 ;;
esac

db_suffix='sslmode=verify-full&sslrootcert=/run/ai-judge/db.crt'
db_url() {
  printf 'postgresql://ajstage_%s:%s@db:5432/%s?%s' "$1" "$2" "$3" "$db_suffix"
}

if [ ! -d secrets ]; then
  staging_secrets=$(mktemp -d ./.secrets-XXXXXXXX)
  admin=$(openssl rand -hex 32)
  migration=$(openssl rand -hex 32)
  web=$(openssl rand -hex 32)
  worker=$(openssl rand -hex 32)
  reconciliation=$(openssl rand -hex 32)
  audit=$(openssl rand -hex 32)
  operator=$(openssl rand -hex 32)

  openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 90 -subj /CN=db \
    -addext 'subjectAltName=DNS:db' -keyout "$staging_secrets/db.key" -out "$staging_secrets/db.crt" 2>/dev/null
  openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 90 -subj /CN=127.0.0.1 \
    -addext 'subjectAltName=IP:127.0.0.1,DNS:localhost' -keyout "$staging_secrets/web.key" -out "$staging_secrets/web.crt" 2>/dev/null
  # Docker mounts only the necessary files. The containing host directory remains private.
  chmod 0444 "$staging_secrets/db.crt" "$staging_secrets/web.crt" "$staging_secrets/web.key"

  printf '%s\n' "$admin" >"$staging_secrets/admin-password"
  {
    printf 'AI_JUDGE_STAGING_ADMIN_DATABASE_URL=%s\n' "$(db_url admin "$admin" postgres)"
    printf 'AI_JUDGE_MIGRATION_DATABASE_URL=%s\n' "$(db_url migration "$migration" ai_judge_staging)"
    printf 'AI_JUDGE_WEB_DATABASE_URL=%s\n' "$(db_url web "$web" ai_judge_staging)"
    printf 'AI_JUDGE_WORKER_DATABASE_URL=%s\n' "$(db_url worker "$worker" ai_judge_staging)"
    printf 'AI_JUDGE_RECONCILIATION_DATABASE_URL=%s\n' "$(db_url reconciliation "$reconciliation" ai_judge_staging)"
    printf 'AI_JUDGE_STAGING_AUDIT_DATABASE_URL=%s\n' "$(db_url audit "$audit" ai_judge_staging)"
  } >"$staging_secrets/migration.env"
  {
    printf 'AI_JUDGE_WEB_DATABASE_URL=%s\n' "$(db_url web "$web" ai_judge_staging)"
    printf 'AI_JUDGE_STAGING_OPERATOR_TOKEN=%s\n' "$operator"
  } >"$staging_secrets/web.env"
  {
    printf 'AI_JUDGE_WORKER_DATABASE_URL=%s\n' "$(db_url worker "$worker" ai_judge_staging)"
    printf 'AI_JUDGE_PUBLIC_EVALUATOR=openai\n'
  } >"$staging_secrets/worker.env"
  printf 'AI_JUDGE_STAGING_AUDIT_DATABASE_URL=%s\n' "$(db_url audit "$audit" ai_judge_staging)" >"$staging_secrets/audit.env"
  : >"$staging_secrets/openai.env"
  mv -T "$staging_secrets" secrets
fi

if [ ! -f secrets/audit.env ]; then
  audit_env=$(mktemp secrets/.audit-env-XXXXXXXX)
  trap 'rm -f -- "$audit_env"' EXIT
  grep -xE 'AI_JUDGE_STAGING_AUDIT_DATABASE_URL=postgresql://ajstage_audit:[0-9a-f]{64}@db:5432/ai_judge_staging\?sslmode=verify-full&sslrootcert=/run/ai-judge/db\.crt' \
    secrets/migration.env >"$audit_env"
  test "$(wc -l <"$audit_env")" -eq 1
  mv -T "$audit_env" secrets/audit.env
  trap - EXIT
fi

if [ "${1:-}" = --retention-secrets ] && [ ! -f secrets/retention.env ]; then
  retention_env=$(mktemp secrets/.retention-env-XXXXXXXX)
  trap 'rm -f -- "$retention_env"' EXIT
  retention=$(openssl rand -hex 32)
  printf 'AI_JUDGE_STAGING_RETENTION_DATABASE_URL=%s\n' "$(db_url retention "$retention" ai_judge_staging)" >"$retention_env"
  ln "$retention_env" secrets/retention.env 2>/dev/null || test -f secrets/retention.env
  rm -f -- "$retention_env"
  trap - EXIT
fi

[ -z "${1:-}" ] || exit 0
docker compose config --quiet
docker compose build web
docker compose up -d web
