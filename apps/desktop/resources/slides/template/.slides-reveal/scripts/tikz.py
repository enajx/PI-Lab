# /// script
# dependencies = ["pymupdf>=1.25,<2"]
# ///
"""Convert drawing commands on stdin to a base64 SVG for the Quarto filter."""

import base64
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import pymupdf


def compiler() -> str:
    """Find Tectonic on PATH or in the local Codex runtime."""
    executable = shutil.which("tectonic")
    if executable:
        return executable
    bundled = (
        Path.home()
        / ".cache/codex-runtimes/codex-primary-runtime/dependencies/bin/override/tectonic"
    )
    if bundled.is_file():
        return str(bundled)
    sys.exit("TikZ requires Tectonic. Install tectonic and add it to PATH.")


def render(commands: str) -> str:
    """Compile one tightly cropped picture, keeping all intermediate files temporary."""
    source = (
        r"""\documentclass[border=2pt]{standalone}
\usepackage{tikz}
\begin{document}
\begin{tikzpicture}
"""
        + commands
        + r"""
\end{tikzpicture}
\end{document}
"""
    )
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        (root / "drawing.tex").write_text(source, encoding="utf-8")
        result = subprocess.run(
            [compiler(), "--untrusted", "drawing.tex"],
            cwd=root,
            check=False,
            stdout=sys.stderr,
        )
        if result.returncode:
            sys.exit("TikZ compilation failed. Drawing commands:\n" + commands)
        with pymupdf.open(root / "drawing.pdf") as pdf:
            if len(pdf) != 1:
                sys.exit("Expected a single TikZ picture page.")
            return pdf[0].get_svg_image(text_as_path=True)


if __name__ == "__main__":
    svg = render(sys.stdin.read())
    sys.stdout.write(base64.b64encode(svg.encode()).decode("ascii"))
