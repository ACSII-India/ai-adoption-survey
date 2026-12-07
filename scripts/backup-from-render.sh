#!/usr/bin/env bash
# Downloads the results workbook from the Render trial (DEV_MOCK) and keeps a
# copy in the local backup folder. Run on a timer (see scripts/systemd/).
#
#   RENDER_URL   service address (default https://tech-adoption.onrender.com)
#   BACKUP_DIR   where copies go  (default <project>/backup)
#
# A new timestamped file is written only when the workbook changed.
# "render-results-latest.xlsx" always holds the most recent download.
# Old copies are never deleted: after a Render restart the server starts a new,
# empty file, so earlier rows only exist in the older timestamped copies.
#
# Only works while Render runs with DEV_MOCK=true (trial sign-in). With the
# real Entra setup the results are already in OneDrive/SharePoint.
set -euo pipefail

RENDER_URL="${RENDER_URL:-https://tech-adoption.onrender.com}"
RENDER_URL="${RENDER_URL%/}"
PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
BACKUP_DIR="${BACKUP_DIR:-$PROJECT_DIR/backup}"
LATEST="$BACKUP_DIR/render-results-latest.xlsx"
LOG="$BACKUP_DIR/backup.log"

mkdir -p "$BACKUP_DIR"
umask 077
# The backup timer and the automatic job both run this script: one at a time.
exec 9>"$BACKUP_DIR/.backup.lock"
flock -w 300 9 || { echo "another backup is still running" >&2; exit 0; }
log() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" | tee -a "$LOG"; }

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
file="$work/results.xlsx"

# Wake the service (a cold start on the Free plan takes up to a minute).
if ! curl -fsS --max-time 120 --retry 2 --retry-delay 10 "$RENDER_URL/healthz" -o /dev/null; then
  log "ERROR service not reachable at $RENDER_URL"
  exit 1
fi

# Employee list for the first screen: send the standard master sheet when
# Render does not have it (after a restart or deploy, or after an edit).
if [ -s "$HOME/.nvm/nvm.sh" ]; then
  # shellcheck disable=SC1091
  . "$HOME/.nvm/nvm.sh" >/dev/null && nvm use --silent 22 >/dev/null || true
fi
if command -v node >/dev/null && [ -d "$PROJECT_DIR/node_modules/exceljs" ]; then
  pmsg="$(RENDER_URL="$RENDER_URL" node "$PROJECT_DIR/scripts/sync-people.js" 2>&1 || true)"
  [ -z "$pmsg" ] || log "$pmsg"
fi

# Download the workbook with the job token (RESULTS_TOKEN or
# assessment/auto/results-token.txt). The token goes in a header file, so it
# never appears in the process list.
token="${RESULTS_TOKEN:-}"
[ -n "$token" ] || token="$(cat "$PROJECT_DIR/assessment/auto/results-token.txt" 2>/dev/null || true)"
token="$(printf '%s' "$token" | tr -d '[:space:]')"
if [ -z "$token" ]; then log "ERROR no RESULTS_TOKEN (environment or assessment/auto/results-token.txt)"; exit 1; fi
printf 'Authorization: Bearer %s\n' "$token" > "$work/auth.hdr"
unset token
code="$(curl -sS --max-time 120 -H @"$work/auth.hdr" -w '%{http_code}' -o "$file" "$RENDER_URL/api/results/download" || true)"
# Older server without the token route (before the surveyor passcode): use the
# old trial sign-in. Once the passcode is set on Render this no longer works.
if [ "$code" = "404" ]; then
  curl -fsS --max-time 60 -c "$work/cookies" -b "$work/cookies" "$RENDER_URL/auth/signin?as=admin" -o /dev/null || true
  code="$(curl -sS --max-time 120 -b "$work/cookies" -w '%{http_code}' -o "$file" "$RENDER_URL/admin/api/download" || true)"
fi

if [ "$code" = "501" ]; then
  log "SKIP Render has no EXCEL_LOCAL_PATH set, so there is no file to download"
  exit 0
fi
# A valid .xlsx is a zip file starting with "PK". Anything else means there are
# no submissions since the last restart (no file yet) or the request failed.
if [ "$code" != "200" ] || [ ! -s "$file" ] || [ "$(head -c2 "$file")" != "PK" ]; then
  # Render answered but has no usable workbook (an empty file was seen right
  # after a deploy). Send the previous copy back: the restore merges it with
  # anything on Render and never overwrites, so this is safe to repeat.
  if [ "$code" = "200" ] && [ -s "$LATEST" ]; then
    rmsg="$(curl -sS --max-time 120 -H @"$work/auth.hdr" -H 'Content-Type: application/octet-stream' \
      --data-binary @"$LATEST" -w ' HTTP %{http_code}' "$RENDER_URL/api/results/restore-workbook" 2>&1 || true)"
    log "RESTORED empty workbook on Render from the previous copy: $(printf '%s' "$rmsg" | tail -c 200)"
    exit 0
  fi
  log "SKIP no workbook available yet (HTTP $code)"
  exit 0
fi

# Render restarted and lost submissions we already had? Send the previous copy
# back (Render merges it with anything submitted since) and keep the previous
# copy as the latest; the next run downloads the restored file.
if [ -s "$HOME/.nvm/nvm.sh" ]; then
  # shellcheck disable=SC1091
  . "$HOME/.nvm/nvm.sh" >/dev/null && nvm use --silent 22 >/dev/null || true
fi
if command -v node >/dev/null && [ -d "$PROJECT_DIR/node_modules/exceljs" ] && [ -f "$LATEST" ]; then
  set +e
  msg="$(RENDER_URL="$RENDER_URL" node "$PROJECT_DIR/scripts/restore-if-needed.js" "$file" "$LATEST" 2>&1)"; rc=$?
  set -e
  if [ $rc -eq 10 ]; then log "$msg"; exit 0; fi
  # A restore was needed but did not work: keep the previous (fuller) copy as
  # the latest and try again next run, instead of saving the emptier download.
  if [ $rc -ne 0 ]; then log "${msg:-RESTORE check failed}; keeping the previous copy, will retry"; exit 0; fi
fi

# Every check-in the assessment job has finished must have its rows in the
# Assessment tabs. The job marks a person done even if that save failed, and
# nothing else retries it, so check the download each time and put back any
# rows that are missing. Never let this stop the backup.
if command -v node >/dev/null && [ -d "$PROJECT_DIR/node_modules/exceljs" ]; then
  vmsg="$(node "$PROJECT_DIR/scripts/verify-assessment-rows.js" --in "$file" --repair 2>&1 || true)"
  case "$vmsg" in
    *"missing rows"*|*"repair failed"*|*"cannot repair"*|*"error:"*)
      log "ASSESSMENT $(printf '%s' "$vmsg" | tr '\n' ' ' | tail -c 300)" ;;
  esac
fi

if [ -f "$LATEST" ] && cmp -s "$file" "$LATEST"; then
  log "OK unchanged"
  exit 0
fi

stamp="$(date '+%Y%m%d-%H%M%S')"
cp "$file" "$BACKUP_DIR/render-results-$stamp.xlsx"
cp "$file" "$LATEST"
log "SAVED render-results-$stamp.xlsx ($(stat -c %s "$file") bytes)"

# Second copy, on request, so the results survive losing the project folder.
# MIRROR_DIR="" switches it off. NOTE: the default is on the same filesystem as
# backup/, so it is protection against losing the folder, NOT against the disk
# filling - point it at a different filesystem for that. Never fail the backup.
MIRROR_DIR="${MIRROR_DIR-/home/sdj29/PROJECT/backups}"
if [ -n "$MIRROR_DIR" ]; then
  if mkdir -p "$MIRROR_DIR" 2>/dev/null \
     && cp "$file" "$MIRROR_DIR/render-results-$stamp.xlsx" 2>/dev/null \
     && cp "$file" "$MIRROR_DIR/render-results-latest.xlsx" 2>/dev/null; then
    :
  else
    log "MIRROR failed to write $MIRROR_DIR (disk full or not writable) - the copy in $BACKUP_DIR is still good"
  fi
fi

# Rolling off-project copy, always overwritten, never timestamped. This is the
# one copy that does not live under a repository folder, so it survives a
# "git clean -xdf" in either project. It holds PII (every person, level and
# score) - mode 600, and never commit it. ROLLING_COPY="" switches it off.
# Never fail the backup.
ROLLING_COPY="${ROLLING_COPY-/home/sdj29/BACKUPS/ai-survey/survey-results-rolling.xlsx}"
if [ -n "$ROLLING_COPY" ]; then
  if mkdir -p "$(dirname "$ROLLING_COPY")" 2>/dev/null \
     && cp "$file" "$ROLLING_COPY.tmp" 2>/dev/null \
     && chmod 600 "$ROLLING_COPY.tmp" 2>/dev/null \
     && mv -f "$ROLLING_COPY.tmp" "$ROLLING_COPY" 2>/dev/null; then
    :
  else
    rm -f "$ROLLING_COPY.tmp" 2>/dev/null || true
    log "ROLLING COPY failed to write $ROLLING_COPY"
  fi
fi

# Keep the local surveyor copy (http://localhost:3100/admin, which reads this
# file on every page load) showing the latest check-ins. It is a view only:
# anything changed on that page is overwritten here by the next new download.
# Copy then rename, so the page never reads a half-written file.
# LOCAL_ADMIN_COPY="" switches it off. Never fail the backup.
LOCAL_ADMIN_COPY="${LOCAL_ADMIN_COPY-$BACKUP_DIR/admin-local-working.xlsx}"
if [ -n "$LOCAL_ADMIN_COPY" ]; then
  if cp "$file" "$LOCAL_ADMIN_COPY.tmp" 2>/dev/null && mv -f "$LOCAL_ADMIN_COPY.tmp" "$LOCAL_ADMIN_COPY" 2>/dev/null; then
    :
  else
    rm -f "$LOCAL_ADMIN_COPY.tmp" 2>/dev/null || true
    log "LOCAL ADMIN COPY failed to write $LOCAL_ADMIN_COPY"
  fi
fi

# Rebuild the review report (backup/AI Survey Review.xlsx). Needs Node and the
# project's node_modules (npm ci); timers do not load nvm, so try it here.
if [ -s "$HOME/.nvm/nvm.sh" ]; then
  # shellcheck disable=SC1091
  . "$HOME/.nvm/nvm.sh" >/dev/null && nvm use --silent 22 >/dev/null || true
fi
if command -v node >/dev/null && [ -d "$PROJECT_DIR/node_modules/exceljs" ]; then
  if node "$PROJECT_DIR/scripts/make-review-report.js" "$LATEST" "$BACKUP_DIR/AI Survey Review.xlsx" >/dev/null 2>"$work/report.err"; then
    log "REPORT AI Survey Review.xlsx updated"
  else
    log "REPORT failed: $(head -c 200 "$work/report.err")"
  fi
else
  log "REPORT skipped (run npm ci in $PROJECT_DIR to enable)"
fi
