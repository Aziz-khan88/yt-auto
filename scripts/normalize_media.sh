#!/usr/bin/env bash
# normalize_media.sh — TITAN-X Media Normalizer
#
# Strips metadata, normalizes filenames, and validates any media assets
# used by the worker (e.g. behavior replay clips, dummy uploads).
# Safe to run repeatedly — idempotent.
#
# Usage:
#   bash scripts/normalize_media.sh [TARGET_DIR]
#   TARGET_DIR defaults to ./media if not provided.

set -euo pipefail

TARGET_DIR="${1:-./media}"
LOG_PREFIX="[NORMALIZE]"
ERRORS=0
PROCESSED=0
SKIPPED=0

# ── Colors ─────────────────────────────────────────────────────────────────
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; NC='\033[0m'

log()   { echo -e "${GREEN}${LOG_PREFIX}${NC} $*"; }
warn()  { echo -e "${YELLOW}${LOG_PREFIX} WARN:${NC} $*"; }
error() { echo -e "${RED}${LOG_PREFIX} ERROR:${NC} $*"; ERRORS=$((ERRORS+1)); }

# ── Dependency check ───────────────────────────────────────────────────────
check_dep() {
  if ! command -v "$1" &>/dev/null; then
    warn "Optional tool '$1' not found — related steps will be skipped."
    return 1
  fi
  return 0
}

HAS_EXIFTOOL=false; check_dep exiftool && HAS_EXIFTOOL=true
HAS_FFMPEG=false;   check_dep ffmpeg   && HAS_FFMPEG=true
HAS_FILE=false;     check_dep file     && HAS_FILE=true

# ── Setup ──────────────────────────────────────────────────────────────────
if [[ ! -d "$TARGET_DIR" ]]; then
  log "Creating media directory: $TARGET_DIR"
  mkdir -p "$TARGET_DIR"
fi

NORMALIZED_DIR="${TARGET_DIR}/.normalized"
mkdir -p "$NORMALIZED_DIR"

log "Scanning: $TARGET_DIR"
log "Output  : $NORMALIZED_DIR"
echo ""

# ── Process files ──────────────────────────────────────────────────────────
shopt -s nullglob
FILES=("$TARGET_DIR"/*.{mp4,webm,mkv,mov,avi,jpg,jpeg,png,gif,webp} 2>/dev/null || true)

if [[ ${#FILES[@]} -eq 0 ]]; then
  warn "No media files found in $TARGET_DIR"
  warn "Place .mp4 / .webm / .jpg / .png files there and re-run."
  exit 0
fi

for FILE in "${FILES[@]}"; do
  [[ -f "$FILE" ]] || continue
  FILENAME=$(basename "$FILE")
  EXT="${FILENAME##*.}"
  EXT_LOWER="${EXT,,}"

  # ── Normalize filename (lowercase, spaces → underscores) ────────────────
  CLEAN_NAME=$(echo "$FILENAME" | tr '[:upper:]' '[:lower:]' | sed 's/ /_/g' | sed 's/[^a-z0-9._-]//g')
  OUT_PATH="${NORMALIZED_DIR}/${CLEAN_NAME}"

  # ── Detect MIME type ──────────────────────────────────────────────────────
  if $HAS_FILE; then
    MIME=$(file --mime-type -b "$FILE")
  else
    MIME="unknown"
  fi

  log "Processing: $FILENAME (${MIME})"

  case "$EXT_LOWER" in
    mp4|webm|mkv|mov|avi)
      if $HAS_FFMPEG; then
        # Re-encode to web-safe H.264 MP4, strip all metadata
        ffmpeg -y -i "$FILE" \
          -c:v libx264 -preset fast -crf 23 \
          -c:a aac -b:a 128k \
          -movflags +faststart \
          -map_metadata -1 \
          -loglevel error \
          "${NORMALIZED_DIR}/${CLEAN_NAME%.*}.mp4" 2>/dev/null \
          && log "  ✓ Re-encoded → ${CLEAN_NAME%.*}.mp4" \
          || error "  ffmpeg failed on $FILENAME"
      else
        cp "$FILE" "$OUT_PATH"
        warn "  Copied without re-encode (ffmpeg not available)"
      fi
      PROCESSED=$((PROCESSED+1))
      ;;

    jpg|jpeg|png|gif|webp)
      if $HAS_EXIFTOOL; then
        # Strip all EXIF/metadata in-place into output dir
        cp "$FILE" "$OUT_PATH"
        exiftool -all= -overwrite_original -quiet "$OUT_PATH" \
          && log "  ✓ Metadata stripped → $CLEAN_NAME" \
          || error "  exiftool failed on $FILENAME"
      else
        cp "$FILE" "$OUT_PATH"
        warn "  Copied without metadata strip (exiftool not available)"
      fi
      PROCESSED=$((PROCESSED+1))
      ;;

    *)
      warn "  Skipping unknown type: $FILENAME"
      SKIPPED=$((SKIPPED+1))
      ;;
  esac
done

# ── Summary ────────────────────────────────────────────────────────────────
echo ""
log "─── Summary ────────────────────────────────────"
log "Processed : $PROCESSED"
log "Skipped   : $SKIPPED"
if [[ $ERRORS -gt 0 ]]; then
  error "Errors    : $ERRORS"
else
  log "Errors    : 0"
fi
log "Output dir: $NORMALIZED_DIR"
log "────────────────────────────────────────────────"

[[ $ERRORS -gt 0 ]] && exit 1 || exit 0
