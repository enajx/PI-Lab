"""Edit YAML cover fields without rewriting unrelated front matter."""

import json
import re
import textwrap

from qmd_blocks import (
    Attrs,
    EditError,
    front_matter_end,
    newline_of,
    update_title_layout,
)

SCALAR = re.compile(
    r"""("(?:\\.|[^"\\])*"|'(?:''|[^'])*'|[^"'|>!&*\[\]{#].*?)([ \t]+#.*|[ \t]*)"""
)
FIELDS = ("size", "width", "top", "left")
COVER_KEYS = ("title", "subtitle", "date", "author", "institute")


def scalar(value: str) -> tuple[str, str]:
    """Read one plain or quoted YAML string and retain the trailing comment."""
    match = SCALAR.fullmatch(value)
    if not match:
        raise EditError("Use a plain string or a list of names for this cover field.")
    raw, tail = match.groups()
    if raw.startswith('"'):
        raw = json.loads(raw)
    elif raw.startswith("'"):
        raw = raw[1:-1].replace("''", "'")
    elif re.search(r":(?:\s|$)", raw):
        raise EditError("Edit structured author or institute metadata in slides.qmd.")
    return raw, tail


def cover_value(lines: list[str], key: str) -> tuple[str, str, list[str]]:
    """Read scalars, multiline subtitles and lists with one name per line."""
    value = lines[0][len(key) + 1 :].strip()
    if len(lines) == 1:
        raw, tail = scalar(value)
        return raw, tail, []
    if key == "subtitle" and re.fullmatch(r"[|>][-+]?(?:\s+#.*)?", value):
        return (
            textwrap.dedent("".join(lines[1:])).replace("\r\n", "\n").rstrip("\n"),
            "",
            [],
        )
    if key in ("author", "institute") and not value:
        names, comments = [], []
        for line in lines[1:]:
            item = re.fullmatch(r"\s*-\s+(.+)", line.rstrip("\r\n"))
            if not item:
                raise EditError("Use one name per list item in slides.qmd.")
            name, comment = scalar(item[1])
            names.append(name)
            comments.append(comment)
        return "\n".join(names), "", comments
    raise EditError(f"Edit this YAML {key} directly in slides.qmd.")


def edit_cover(text: str, req: dict) -> tuple[str, str]:
    """Change only the selected cover field and its own layout keys."""
    key = req.get("field", "title")
    if key not in COVER_KEYS or req.get("id") != "title-slide":
        raise EditError("Invalid cover field.")
    lines = text.splitlines(keepends=True)
    end = front_matter_end(lines)
    indexes = [i for i in range(1, end - 1) if lines[i].startswith(key + ":")]
    if len(indexes) != 1:
        raise EditError(f"Expected one {key} in the YAML front matter.")
    i = indexes[0]
    stop = i + 1
    for j in range(i + 1, end - 1):
        if not lines[j].strip() or lines[j].startswith("#"):
            continue
        if not lines[j][0].isspace() and not lines[j].startswith("- "):
            break
        stop = j + 1

    nl = newline_of(text)
    if req["op"] in ("read-title", "title"):
        title, tail, comments = cover_value(lines[i:stop], key)
        if req["op"] == "read-title":
            return text, title
        new = req.get("title")
        if not isinstance(new, str) or not new.strip() or "\r" in new:
            raise EditError(f"Enter a nonempty {key}.")
        if key in ("date", "title") and "\n" in new:
            raise EditError(f"Enter the {key} on one line.")
        new = new.strip()
        if new != title:
            if comments or (key in ("author", "institute") and "\n" in new):
                names = new.splitlines()
                if any(not name.strip() for name in names) or any(
                    comments[len(names) :]
                ):
                    raise EditError(
                        "Provide one name per line and keep commented entries."
                    )
                lines[i] = (
                    key
                    + ":"
                    + nl
                    + "".join(
                        "  - "
                        + json.dumps(name.strip(), ensure_ascii=False)
                        + (comments[n] if n < len(comments) else "")
                        + nl
                        for n, name in enumerate(names)
                    )
                )
            elif stop > i + 1:
                lines[i] += "".join("  " + line + nl for line in new.split("\n"))
            else:
                lines[i] = key + ": " + json.dumps(new, ensure_ascii=False) + tail + nl
            lines[i + 1 : stop] = [""] * (stop - i - 1)

    attrs = Attrs("")
    prefix = f"cover-{key}-"
    for j in range(1, end - 1):
        item = re.fullmatch(
            prefix + r"(size|width|left|top):\s*(-?\d+(?:px|%))\s*", lines[j]
        )
        if item:
            attrs.set("data-title-" + item[1], item[2])
            lines[j] = ""
        elif lines[j].startswith(tuple(prefix + field + ":" for field in FIELDS)):
            raise EditError(f"Unexpected cover {key} layout in slides.qmd.")
    update_title_layout(attrs, req)
    layout = [
        f"{prefix}{field}: {value}{nl}"
        for field in FIELDS
        if (value := attrs.get("data-title-" + field))
    ]
    lines[end - 1 : end - 1] = layout
    return "".join(lines), f"cover {key} updated"
