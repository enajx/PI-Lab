#!/usr/bin/env bash
# Live preview (or: slides preview). Runs `quarto preview` on a fixed port (default 4400) and,
# on the next port, .slides-reveal/scripts/deck-server.py: the export panel's (P) "Single HTML" asks it to
# build the single HTML from the current slides.qmd at the moment of the click (nothing is kept),
# and edit mode (E) asks it to write a dragged block's width or position into slides.qmd.
# Extra arguments go to quarto preview, e.g. .slides-reveal/scripts/preview.sh --no-browser --port 4400
set -uo pipefail
cd "$(dirname "$0")/../.."
QMD=slides.qmd
ARGS=("$@")
PORT=4400
for ((i = 0; i < ${#ARGS[@]}; i++)); do
  [[ ${ARGS[i]} == --port ]] && PORT=${ARGS[i+1]}
done
[[ " ${ARGS[*]-} " == *" --port "* ]] || ARGS+=(--port "$PORT")

SLIDES_FILE_EDITOR=$(python3 .slides-reveal/scripts/file-editor.py --start) || exit 1
export SLIDES_FILE_EDITOR
python3 .slides-reveal/scripts/deck-server.py "$((PORT + 1))" "$PORT" & SERVER=$!
trap 'kill $SERVER 2>/dev/null' EXIT
quarto preview "$QMD" "${ARGS[@]}"
