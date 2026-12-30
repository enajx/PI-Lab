#!/usr/bin/env bash
# Replace export/slides.html and export/slides.pdf from the same render.
# By default the exports work offline: math is converted to SVG and the background library is
# embedded (.slides-reveal/scripts/offline.mjs, local copies in .slides-reveal/scripts/vendor/). --online keeps loading MathJax
# and the background library from their CDNs when the file is opened (a smaller file).
#   .slides-reveal/scripts/export.sh --html-to <file>   only the single HTML, written to <file>
#                                        (used by .slides-reveal/scripts/deck-server.py for P -> Single HTML)
set -euo pipefail
cd "$(dirname "$0")/../.."
QMD=slides.qmd
HTML_ONLY=; OFFLINE=1
while (( $# )); do
  case $1 in
    --html-to) HTML_ONLY=${2:?usage: export.sh [--online] [--html-to <file>]}; shift ;;
    --online)  OFFLINE= ;;
    *) echo "usage: export.sh [--online] [--html-to <file>]" >&2; exit 2 ;;
  esac
  shift
done

# render in a temporary copy: an embed-resources render deletes slides_files/, which the live
# preview needs, and must not overwrite the preview's slides.html
TMP=$(mktemp -d); trap 'rm -rf "$TMP"; [ -n "${SRV:-}" ] && kill $SRV 2>/dev/null || true' EXIT
rsync -a --exclude export --exclude experiments --exclude '*_files' --exclude 'slides.html' --exclude '.slides-reveal/scripts/vendor' ./ "$TMP/"
(cd "$TMP" && quarto render "$QMD" -M embed-resources:true -M edit-map:false --quiet)
BUILT="$TMP/${QMD%.qmd}.html"
[[ -n $OFFLINE ]] && TMPDIR="$TMP" node .slides-reveal/scripts/offline.mjs "$BUILT"
# 1. single HTML. The exported file always uses a fixed background, never the viewer's own saved
#    choice; the deck default here, replaced by the presenter's current choice when downloaded
#    with P -> Single HTML
DST=${HTML_ONLY:-$TMP/offline.html}
mkdir -p "$(dirname "$DST")"
EFFECT=$(sed -n "s/^const BG_EFFECT = '\\([a-z-]*\\)'.*/\\1/p" .slides-reveal/theme/background.html)
BGTHEME=$(sed -n "s/^const BG_THEME = '\\([a-z-]*\\)'.*/\\1/p" .slides-reveal/theme/background.html)
python3 - "$BUILT" "$DST" "${EFFECT:-neuro}" "${BGTHEME:-blue}" <<'PY'
import os, re, sys
src, dst, effect, theme = sys.argv[1:5]
s = open(src, encoding='utf-8').read()
tag = ('<script>window.BG_FIXED = window.BG_FIXED || {"on": true, "effect": "%s", "theme": "%s"};'
       'window.HIDDEN_FIXED = window.HIDDEN_FIXED || [];</script>') % (effect, theme)
s = re.sub(r'<head[^>]*>', lambda m: m.group(0) + tag, s, count=1)
open(dst + '.tmp', 'w', encoding='utf-8').write(s)
os.replace(dst + '.tmp', dst)          # never leave a half-written file
PY
[[ -n $HTML_ONLY ]] && exit 0


# 2. PDF from the print view of the same fresh render, served locally
PORT=$((9000 + RANDOM % 900))
python3 -m http.server "$PORT" --bind 127.0.0.1 --directory "$TMP" >/dev/null 2>&1 & SRV=$!
sleep 1
TMPDIR="$TMP" node .slides-reveal/scripts/print-pdf.mjs "http://127.0.0.1:$PORT/${QMD%.qmd}.html?print-pdf" "$TMP/slides.pdf" >/dev/null

# Keep the previous pair intact if either renderer fails.
test -s "$DST" && test -s "$TMP/slides.pdf" || exit 1
mkdir -p export
mv -f "$DST" export/slides.html
mv -f "$TMP/slides.pdf" export/slides.pdf
echo "wrote export/slides.html"
echo "wrote export/slides.pdf"
