"""Embed Lucide icons (https://lucide.dev, ISC licence) in hand-built SVG diagrams.
Icons are cached in figures/src/icons/; fetch a new one with:
  curl -sf -o figures/src/icons/<name>.svg https://cdn.jsdelivr.net/npm/lucide-static@0.460.0/icons/<name>.svg"""
import re
from pathlib import Path

ICONS = Path(__file__).resolve().parent / 'icons'

def icon(name, x, y, size, color='#14171c', stroke=1.6):
    """SVG group drawing icon `name` with its top-left at (x, y), `size` px wide."""
    src = (ICONS / f'{name}.svg').read_text()
    body = re.search(r'<svg[^>]*>(.*)</svg>', src, re.S).group(1)
    body = re.sub(r'<!--.*?-->', '', body, flags=re.S).strip()
    k = size / 24
    return (f'<g transform="translate({x:.1f} {y:.1f}) scale({k:.4f})" fill="none" stroke="{color}" '
            f'stroke-width="{stroke}" stroke-linecap="round" stroke-linejoin="round">{body}</g>')
