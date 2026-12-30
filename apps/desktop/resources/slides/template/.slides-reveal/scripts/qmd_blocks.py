"""Find a slide block in slides.qmd and rewrite its size or position (edit mode, E).

Used by .slides-reveal/scripts/deck-server.py (POST /edit). Standard library only.

How a block on the page is found in the file:
  1. .slides-reveal/theme/edit-map.lua, run in the normal render, marks every top-level block of every slide
     with <!--eb S B kind fingerprint slide-id--> (slide ordinal, block ordinal in the slide).
  2. chunks() splits slides.qmd into top-level source chunks with exact character spans.
  3. dump_map() runs the same filter in dump mode through pandoc on the file with a sentinel
     comment before every chunk, so pandoc itself says which chunk produced which block.
  4. resolve() accepts an edit only when the page's marker (slide id, kind, fingerprint) equals
     the dump's entry and that entry came from exactly one chunk; anything else is refused with
     EditError, and the file is not touched.

What is written (apply_edit):
  ::: {.block}                    ->  ::: {.block style="width: 60%;"}
  ![](a.svg){.nostretch}          ->  ![](a.svg){.nostretch width="45%"}
  ::: {.column width="55%"}       ->  ::: {.column width="50%"}
  bare paragraph / list / code /  ->  ::: {.sized style="width: 60%;"}  ...  :::
    include (wrapped)
  free position                   ->  {... .absolute top=200 left=820 width=640}   (slide px)
Reset removes what edit mode wrote; a .sized wrapper with nothing else left is removed again,
so the file goes back to its original bytes.

Undo / redo (Cmd+Z, Cmd+Y / Cmd+Shift+Z in edit mode): Editor keeps every write's file before and
after (in memory, for as long as the helper runs). Undo writes the earlier version back only while
slides.qmd is still exactly what edit mode wrote; after a change made elsewhere (an editor) the
history no longer applies and is dropped, so nothing typed by hand is ever overwritten.
"""
import hashlib
import json
import os
import re
import shutil
import subprocess
import threading

DECK = os.path.abspath(os.path.join(os.path.dirname(__file__), "../.."))
FILTER = os.path.join(DECK, '.slides-reveal', 'theme', 'edit-map.lua')


class EditError(Exception):
    """An edit that can't be made safely; the message is shown in the deck."""


# ---------------------------------------------------------------- chunker

CODE_FENCE = re.compile(r'^ {0,3}(`{3,}|~{3,})')
DIV_OPEN = re.compile(r'^ {0,3}:{3,}\s*(\{.*\}|[^\s{}:]\S*)\s*:*\s*$')
DIV_CLOSE = re.compile(r'^ {0,3}:{3,}\s*$')
HEADER = re.compile(r'^#{1,6}(\s|$)')
COMMENT = re.compile(r'^ {0,3}<!--')
INCLUDE = re.compile(r'^\{\{<\s*include\s+(\S+?)\s*>\}\}\s*$')
HTML_BLOCK = re.compile(r'^ {0,3}<(div|figure|svg|table|section|details|ul|ol|pre|iframe|video|'
                        r'audio|style|script|center|blockquote|dl|form|canvas|aside|nav|header|footer)'
                        r'(?=[\s>/])', re.I)
LIST = re.compile(r'^ {0,3}([-+*]|\d+[.)]|#[.)])(\s|$)')
HR = re.compile(r'^ {0,3}((\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$')
DEF = re.compile(r'^ {0,3}\[[^\]]+\]:')
DEFLIST = re.compile(r'^ {0,3}[:~](\s|$)')


def blank(line):
    return line.strip() == ''


def code_end(lines, i):
    """index after the closing line of the code fence opened at lines[i]"""
    m = re.match(r'^\s*(`{3,}|~{3,})', lines[i])
    ch, n = m.group(1)[0], len(m.group(1))
    close = re.compile(r'^\s*' + re.escape(ch) + '{' + str(n) + r',}\s*$')
    for j in range(i + 1, len(lines)):
        if close.match(lines[j]):
            return j + 1
    return len(lines)


def div_end(lines, i):
    """index after the closing fence of the fenced div opened at lines[i]"""
    depth, j = 0, i
    while j < len(lines):
        line = lines[j]
        if j > i and CODE_FENCE.match(line):
            j = code_end(lines, j)
            continue
        if DIV_OPEN.match(line):
            depth += 1
        elif DIV_CLOSE.match(line):
            depth -= 1
            if depth == 0:
                return j + 1
        j += 1
    return len(lines)


def html_end(lines, i, tag):
    opens = re.compile(r'<' + tag + r'(?=[\s>/])', re.I)
    closes = re.compile(r'</' + tag + r'\s*>', re.I)
    depth, j = 0, i
    while j < len(lines):
        depth += len(opens.findall(lines[j])) - len(closes.findall(lines[j]))
        j += 1
        if depth <= 0:
            break
    while j < len(lines) and not blank(lines[j]):
        j += 1
    return j


def next_nonblank(lines, j):
    while j < len(lines) and blank(lines[j]):
        j += 1
    return j


def list_end(lines, i):
    ordered = not re.match(r'^ {0,3}[-+*]', lines[i])
    same = re.compile(r'^ {0,3}(\d+[.)]|#[.)])(\s|$)' if ordered else r'^ {0,3}[-+*](\s|$)')
    j = i + 1
    while j < len(lines):
        line = lines[j]
        if blank(line):
            k = next_nonblank(lines, j)
            if k < len(lines) and (same.match(lines[k]) or re.match(r'^( {2,}|\t)', lines[k])):
                j = k
                continue
            return j
        if re.match(r'^\s+(`{3,}|~{3,})', line):
            j = code_end(lines, j)
            continue
        if not line.startswith((' ', '\t')) and (HEADER.match(line) or DIV_OPEN.match(line)
                                                 or DIV_CLOSE.match(line) or CODE_FENCE.match(line)):
            return j
        j += 1
    return j


def para_end(lines, i):
    j = i + 1
    while j < len(lines):
        line = lines[j]
        if blank(line):
            k = next_nonblank(lines, j)
            if k < len(lines) and (DEFLIST.match(lines[k]) and not DIV_OPEN.match(lines[k])
                                   or lines[k].startswith('Table:')):
                j = k
                continue
            return j
        if CODE_FENCE.match(line) or DIV_OPEN.match(line) or DIV_CLOSE.match(line):
            return j
        j += 1
    return j


class Chunk:
    def __init__(self, kind, first, last, start, end, path=None):
        self.kind, self.first, self.last = kind, first, last   # line range [first, last)
        self.start, self.end = start, end                       # character span [start, end)
        self.path = path                                        # include target

    def __repr__(self):
        return f'Chunk({self.kind}, lines {self.first + 1}-{self.last})'


def front_matter_end(lines):
    if lines and lines[0].rstrip('\r\n') == '---':
        for j in range(1, len(lines)):
            if lines[j].rstrip('\r\n') in ('---', '...'):
                return j + 1
    return 0


def chunks(text):
    """top-level source chunks of a .qmd text, after the YAML front matter"""
    lines = text.splitlines(keepends=True)
    offs = [0]
    for line in lines:
        offs.append(offs[-1] + len(line))
    out = []
    i = front_matter_end(lines)
    while i < len(lines):
        line = lines[i]
        if blank(line):
            i += 1
            continue
        path = None
        if HEADER.match(line):
            kind, j = 'header', i + 1
        elif CODE_FENCE.match(line):
            kind, j = 'code', code_end(lines, i)
        elif DIV_OPEN.match(line):
            kind, j = 'div', div_end(lines, i)
        elif COMMENT.match(line):
            j = i
            while j < len(lines) and '-->' not in lines[j]:
                j += 1
            kind, j = 'comment', min(j + 1, len(lines))
        elif INCLUDE.match(line):
            kind, j, path = 'include', i + 1, INCLUDE.match(line).group(1)
        elif HR.match(line):
            kind, j = 'hr', i + 1
        elif HTML_BLOCK.match(line):
            kind, j = 'html', html_end(lines, i, HTML_BLOCK.match(line).group(1))
        elif LIST.match(line):
            kind, j = 'list', list_end(lines, i)
        elif DEF.match(line):
            j = i + 1
            while j < len(lines) and (lines[j].startswith((' ', '\t')) and not blank(lines[j])):
                j += 1
            kind = 'def'
        else:
            kind, j = 'para', para_end(lines, i)
        out.append(Chunk(kind, i, j, offs[i], offs[j], path))
        i = j
    return out


# ---------------------------------------------------------------- pandoc dump

def pandoc_cmd():
    env = os.environ.get('QUARTO_PANDOC')
    if env:
        return [env]
    q = shutil.which('quarto')
    if q:
        tools = os.path.join(os.path.dirname(os.path.realpath(q)), 'tools')
        for p in (os.path.join(tools, 'pandoc'), os.path.join(tools, 'aarch64', 'pandoc'),
                  os.path.join(tools, 'x86_64', 'pandoc')):
            if os.access(p, os.X_OK):
                return [p]
        return [q, 'pandoc']
    p = shutil.which('pandoc')
    if p:
        return [p]
    raise EditError('Pandoc not found (quarto is not on PATH).')


def expand_includes(text, base, depth=0):
    if depth > 8:
        raise EditError('Includes nested too deeply.')
    out = []
    for line in text.splitlines(keepends=True):
        m = INCLUDE.match(line)
        if m:
            path = os.path.join(base, m.group(1))
            try:
                with open(path, encoding='utf-8') as f:
                    inc = f.read()
            except OSError:
                raise EditError(f'Included file {m.group(1)} not found.')
            out.append(expand_includes(inc, os.path.dirname(path), depth + 1))
            if not inc.endswith('\n'):
                out.append('\n')
        else:
            out.append(line)
    return ''.join(out)


_cache = {}


def dump_map(text, base=DECK):
    """{slides: [{s, id}], blocks: [{s, b, k, fp, id, chunk, cols}]} with chunk = index into chunks(text)"""
    key = hashlib.sha1(text.encode('utf-8')).hexdigest()
    if key in _cache:
        return _cache[key]
    cs = chunks(text)
    lines = text.splitlines(keepends=True)
    parts = [''.join(lines[:front_matter_end(lines)])]
    for n, c in enumerate(cs):
        body = expand_includes(text[c.start:c.end], base)   # also includes inside a ::: div
        if not body.endswith('\n'):
            body += '\n'
        parts.append(f'\n<!--@@c{n}@@-->\n\n{body}')
    run = subprocess.run(pandoc_cmd() + ['-f', 'markdown', '-t', 'json', '-L', FILTER,
                                         '-M', 'edit-map-dump=true'],
                         input=''.join(parts), capture_output=True, text=True, cwd=base)
    if run.returncode != 0:
        raise EditError('Pandoc could not read slides.qmd: ' + (run.stderr.strip()[:300] or 'unknown error'))
    meta = json.loads(run.stdout)['meta'].get('edit-map')
    if not meta:
        raise EditError('The block map filter (.slides-reveal/theme/edit-map.lua) gave no result.')
    result = json.loads(meta['c'] if isinstance(meta.get('c'), str) else pandoc_text(meta))
    # Lua serializes an empty block list as {} after deleting the last block.
    if result['blocks'] == {}:
        result['blocks'] = []
    if len(_cache) > 8:
        _cache.clear()
    _cache[key] = result
    return result


def pandoc_text(meta):
    """MetaInlines -> plain string (in case pandoc parsed the JSON string as Markdown)"""
    out = []
    for il in meta.get('c', []):
        out.append(' ' if il['t'] in ('Space', 'SoftBreak') else il.get('c', '') if il['t'] == 'Str' else '')
    return ''.join(out)


# ---------------------------------------------------------------- attributes

TOKEN = re.compile(r'(\s*)(\.[^\s}]+|#[^\s}]+|[^\s=}]+=(?:"(?:[^"\\]|\\.)*"|\'[^\']*\'|[^\s}]+)|[^\s}]+)')


class Attrs:
    """the inside of a {...} attribute block, edited token by token (untouched tokens keep their bytes)"""

    def __init__(self, inner):
        self.tokens, pos = [], 0
        while True:
            m = TOKEN.match(inner, pos)
            if not m or m.end() == pos:
                break
            self.tokens.append([m.group(1), m.group(2)])
            pos = m.end()
        self.tail = inner[pos:]

    def __str__(self):
        return '{' + ''.join(a + b for a, b in self.tokens) + self.tail + '}'

    def empty(self):
        return not self.tokens

    def _key(self, tok):
        m = re.match(r'([^\s=}]+)=', tok)
        return m.group(1) if m else None

    def classes(self):
        return [t[1:] for _, t in self.tokens if t.startswith('.')]

    def has_class(self, c):
        return c in self.classes()

    def add_class(self, c):
        if not self.has_class(c):
            self._append('.' + c)

    def remove_class(self, c):
        self.tokens = [t for t in self.tokens if t[1] != '.' + c]
        self._fix_lead()

    def get(self, key):
        for _, t in self.tokens:
            if self._key(t) == key:
                v = t[len(key) + 1:]
                return v[1:-1] if v[:1] in '"\'' and len(v) > 1 else v
        return None

    def set(self, key, value, quote=False):
        for tok in self.tokens:
            if self._key(tok[1]) == key:
                old = tok[1][len(key) + 1:]
                q = old[0] if old[:1] in '"\'' else ('"' if quote or re.search(r'[\s;%]', value) else '')
                tok[1] = f'{key}={q}{value}{q}'
                return
        q = '"' if quote or re.search(r'[\s;%]', value) else ''
        self._append(f'{key}={q}{value}{q}')

    def remove(self, key):
        self.tokens = [t for t in self.tokens if self._key(t[1]) != key]
        self._fix_lead()

    def _append(self, tok):
        self.tokens.append([' ' if self.tokens else '', tok])

    def _fix_lead(self):
        if self.tokens and self.tokens[0][0] and not self.tail.strip():
            self.tokens[0][0] = ''

    # style="...; width: N%;"
    def set_style_width(self, value):
        style = self.get('style') or ''
        decls = [d for d in style.split(';')]
        for n, d in enumerate(decls):
            if d.split(':')[0].strip().lower() == 'width':
                lead = re.match(r'\s*', d).group(0)
                decls[n] = f'{lead}width: {value}'
                self.set('style', ';'.join(decls), quote=True)
                return
        base = style.strip()
        if base and not base.endswith(';'):
            base += ';'
        self.set('style', (base + ' ' if base else '') + f'width: {value};', quote=True)

    def remove_style_width(self):
        style = self.get('style')
        if style is None:
            return
        decls = [d for d in style.split(';') if d.split(':')[0].strip().lower() != 'width']
        rest = ';'.join(decls).strip()
        if not rest.strip('; '):
            self.remove('style')
        else:
            self.set('style', rest if rest.endswith(';') else rest + ';', quote=True)

    def clear_position(self):
        self.remove_class('absolute')
        for k in ('top', 'left', 'bottom', 'right'):
            self.remove(k)

    def place(self, top, left, width):
        self.remove_class('movable')
        self.add_class('absolute')
        for k in ('bottom', 'right'):
            self.remove(k)
        self.set('top', str(top))
        self.set('left', str(left))
        self.set('width', str(width))


# ---------------------------------------------------------------- locating attributes in source

DIV_LINE = re.compile(r'^( {0,3}:{3,}\s*)(\{.*\}|[^\s{}:]\S*)(.*?)(\r?\n)?$')


def div_attrs_span(text, line_start):
    """(start, end, Attrs) of the attribute part of the fenced-div line starting at line_start"""
    line_end = text.find('\n', line_start)
    line_end = len(text) if line_end < 0 else line_end + 1
    m = DIV_LINE.match(text[line_start:line_end])
    if not m:
        raise EditError('Could not read this block\'s ::: line in slides.qmd.')
    a, b = line_start + m.start(2), line_start + m.end(2)
    part = m.group(2)
    return a, b, Attrs(part[1:-1] if part.startswith('{') else '.' + part)


def image_attrs_span(text, start, end):
    """(start, end, Attrs, had_braces) of the first image's {...} in text[start:end]"""
    i = text.find('![', start, end)
    if i < 0:
        raise EditError('No image found in this block in slides.qmd.')
    j, depth = i + 1, 0
    while j < end:
        ch = text[j]
        if ch == '\\':
            j += 2
            continue
        if ch == '[':
            depth += 1
        elif ch == ']':
            depth -= 1
            if depth == 0:
                break
        j += 1
    if j >= end or text[j + 1:j + 2] != '(':
        raise EditError('Could not read the image in slides.qmd.')
    k, depth = j + 1, 0
    while k < end:
        ch = text[k]
        if ch == '(':
            depth += 1
        elif ch == ')':
            depth -= 1
            if depth == 0:
                break
        k += 1
    k += 1
    if text[k:k + 1] == '{':
        close = text.find('}', k, end)
        if close < 0:
            raise EditError('Could not read the image\'s {…} in slides.qmd.')
        return k, close + 1, Attrs(text[k + 1:close]), True
    return k, k, Attrs(''), False


def child_column_lines(text, chunk):
    """line starts of the direct child ::: divs of a columns chunk"""
    lines = text[chunk.start:chunk.end].splitlines(keepends=True)
    out, depth, off, j = [], 0, chunk.start, 0
    while j < len(lines):
        line = lines[j]
        if j > 0 and CODE_FENCE.match(line):
            stop = code_end(lines, j)
            off += sum(len(x) for x in lines[j:stop])
            j = stop
            continue
        if DIV_OPEN.match(line):
            if depth == 1:
                out.append(off)
            depth += 1
        elif DIV_CLOSE.match(line):
            depth -= 1
        off += len(line)
        j += 1
    return out


# ---------------------------------------------------------------- resolve + apply

def sha1(data):
    return hashlib.sha1(data).hexdigest()


def same_kind(page, dump):
    """Quarto turns some raw HTML (e.g. a {=html} table) into a div or table that plain pandoc keeps raw;
    the text fingerprint still has to match"""
    return page == dump or ('raw' in (page, dump) and {page, dump} <= {'raw', 'div', 'table'})


def resolve(text, req, base=DECK):
    """the chunks the request's blocks came from; EditError when the page and file disagree"""
    m = dump_map(text, base)
    cs = chunks(text)
    s, bs, ks, fps = req['s'], req['b'], req['k'], req['fp']
    slide_id = req.get('id') or ''
    found = []
    for b, k, fp in zip(bs, ks, fps):
        e = next((x for x in m['blocks'] if x['s'] == s and x['b'] == b), None)
        where = f'slide {s}' + (f' ({slide_id})' if slide_id else '') + f', block {b + 1}'
        if e is None:
            raise EditError(f'Couldn\'t find {where} in slides.qmd. Nothing was changed.')
        if (e['id'] or '') != slide_id or not same_kind(k, e['k']) or e['fp'] != fp:
            raise EditError(f'Couldn\'t match {where}: the page shows {k} "{fp}", the file has '
                            f'{e["k"]} "{e["fp"]}" on slide "{e["id"]}". Nothing was changed.')
        if e['chunk'] < 0 or sum(1 for x in m['blocks'] if x['chunk'] == e['chunk']) != 1:
            raise EditError(f'{where.capitalize()} comes from source text that makes several blocks '
                            '(e.g. an include). Put it inside a ::: div to edit it as one block.')
        found.append((cs[e['chunk']], e))
    for (c1, e1), (c2, e2) in zip(found, found[1:]):
        if e2['chunk'] != e1['chunk'] + 1:
            raise EditError('These blocks are not next to each other in slides.qmd.')
    return found


def newline_of(text):
    return '\r\n' if '\r\n' in text else '\n'


def wrap(text, start, end, attrs, nl):
    body = text[start:end]
    if not body.endswith(('\n', '\r')):
        body += nl
    inner = [len(m.group(1)) for m in re.finditer(r'^ {0,3}(:{3,})', body, re.M)]
    fence = ':' * max([3] + [n + 1 for n in inner])
    return text[:start] + f'{fence} {attrs}{nl}' + body + f'{fence}{nl}' + text[end:]


def pct(v):
    v = float(v)
    if not 1 <= v <= 100:
        raise EditError('Width must be between 1% and 100%.')
    return f'{round(v)}%'


def px(v, lo=-2000, hi=4000):
    v = int(round(float(v)))
    if not lo <= v <= hi:
        raise EditError('Position out of range.')
    return v


def update_title_layout(at: Attrs, req: dict) -> None:
    """Change only the heading's layout attributes. Leave slide settings intact."""
    op = req['op']
    if op == 'title':
        font = req.get('font')
        if font is None:
            at.remove('data-title-size')
        elif type(font) is int and 1 <= font <= 300:
            at.set('data-title-size', f'{font}px', quote=True)
        else:
            raise EditError('Enter a font size from 1 to 300 px.')
    elif op == 'place':
        for key in ('left', 'top', 'width'):
            value = px(req[key], 1 if key == 'width' else -2000, 4000)
            at.set('data-title-' + key, f'{value}px', quote=True)
    elif op in ('size', 'auto'):
        at.remove('data-title-left')
        at.remove('data-title-top')
        at.set('data-title-width', pct(req['pct']), quote=True)
    elif op == 'reset':
        for key in ('left', 'top', 'width', 'size'):
            at.remove('data-title-' + key)
    else:
        raise EditError('Unknown title edit.')


def edit_title(text: str, req: dict, base: str) -> tuple[str, str]:
    """Resolve a slide heading separately from its body blocks and keep the slide ID."""
    if req['b'] != [-1] or req.get('col') is not None:
        raise EditError('Invalid title selection.')
    if req['s'] == 0:
        from cover_title import edit_cover

        return edit_cover(text, req)

    slides = dump_map(text, base)['slides']
    slide = next((item for item in slides if item['s'] == req['s']), None)
    if not slide or not slide.get('id') or slide['id'] != req.get('id'):
        raise EditError('This slide does not match the heading in slides.qmd.')
    parts = chunks(text)
    index = slide.get('chunk', -1)
    if not 0 <= index < len(parts) or parts[index].kind != 'header':
        raise EditError('This title needs its own # or ## heading in slides.qmd.')
    part = parts[index]
    line = text[part.start:part.end].rstrip('\r\n')
    heading = re.fullmatch(r'(#{1,2}[ \t]+)(.+?)([ \t]*)', line)
    if not heading:
        raise EditError('Expected a # or ## heading in slides.qmd.')
    prefix, raw, trailing = heading.groups()
    # A Markdown span such as [words]{.accent} belongs to the title text.
    suffix = re.search(r'([ \t]*)\{((?:[^{}"]|"(?:[^"\\]|\\.)*")*)\}$', raw)
    gap, attrs = ' ', Attrs('')
    if suffix and (suffix[1] or suffix[2].startswith('#')):
        candidate = Attrs(suffix[2])
        # Pandoc leaves literal braces such as {x} in the heading.
        if candidate.tokens and all(
            token.startswith(('#', '.')) or '=' in token or token == '-'
            for _, token in candidate.tokens
        ):
            gap, attrs, raw = suffix[1], candidate, raw[:suffix.start()]
    if req['op'] == 'read-title':
        return text, raw

    update_title_layout(attrs, req)
    if req['op'] == 'title':
        title = req.get('title')
        if not isinstance(title, str) or not title.strip() or title.splitlines() != [title]:
            raise EditError('Enter a nonempty title on one line.')
        if title.strip() != raw:
            raw = title.strip()
            if not any(token.startswith('#') for _, token in attrs.tokens):
                attrs._append('#' + slide['id'])
    replacement = prefix + raw + ('' if attrs.empty() else gap + str(attrs)) + trailing
    new = text[:part.start] + replacement + text[part.start + len(line):]
    if dump_map(new, base)['slides'] != slides:
        raise EditError('This change would alter slide links or the slide structure.')
    return new, 'title updated'


def validate_body(markdown: str) -> None:
    """Reject slide boundaries and fences that could capture a neighboring block."""
    if not markdown.strip():
        raise EditError('A block needs some Markdown.')
    # A sentinel distinguishes an unterminated fence from a closing fence at EOF.
    lines = markdown.splitlines(keepends=True) + ['']
    depth = i = 0
    while i < len(lines):
        line = lines[i]
        if CODE_FENCE.match(line):
            i = code_end(lines, i)
            if i == len(lines):
                raise EditError('Close the code fence before saving this block.')
            continue
        if re.match(r'^#{1,2}(?:\s|$)', line) or HR.match(line):
            raise EditError('Edit a slide heading separately from the body.')
        if DIV_OPEN.match(line):
            depth += 1
        elif DIV_CLOSE.match(line):
            depth -= 1
            if depth < 0:
                break
        i += 1
    if depth:
        raise EditError('Check the opening and closing ::: lines in this block.')


def edit_body(text: str, req: dict, base: str) -> tuple[str, dict]:
    """Read or replace one body unit, preserving its outer fence and adjacent source."""
    found = resolve(text, req, base)
    kinds = [entry['k'] for _, entry in found]
    if (req.get('col') is not None or kinds[0] in ('comment', 'notes')
            or (len(found) > 1 and kinds not in (['para', 'ul'], ['para', 'ol']))):
        raise EditError('Select one visible body block.')
    first, last = found[0][0], found[-1][0]
    start, end = first.start, last.end
    if req['op'] == 'delete':
        return replace_body(text, base, found, '')
    source = text[start:end]
    nl = newline_of(text)
    attrs = Attrs('')
    fenced = first.kind == 'div'
    if fenced:
        lines = source.splitlines(keepends=True)
        if len(lines) < 2 or not DIV_CLOSE.match(lines[-1]):
            raise EditError('Cannot find the closing ::: for this block.')
        a, b, attrs = div_attrs_span(text, start)
        source = ''.join(lines[1:-1])
    raw = source.removesuffix(nl).replace('\r\n', '\n')
    size = attrs.get('data-body-size')
    if req['op'] == 'read-body':
        return text, {'ok': True, 'changed': False, 'text': raw, 'font': int(size[:-2]) if size else None}

    body, font = req.get('text'), req.get('font')
    if not isinstance(body, str) or (font is not None and (type(font) is not int or not 1 <= font <= 300)):
        raise EditError('Enter Markdown and a font size from 1 to 300 px or leave the size empty.')
    body = body.replace('\r\n', '\n').replace('\r', '\n')
    validate_body(body)
    replacement = body.replace('\n', nl) + (nl if source.endswith(nl) else '')
    if fenced:
        if font is not None:
            attrs.set('data-body-size', f'{font}px', quote=True)
        elif size:
            attrs.remove('data-body-size')
        unwrap = size and font is None and attrs.classes() == ['sized'] and len(attrs.tokens) == 1
        if not unwrap:
            opener = lines[0]
            if size or font is not None:
                opener = text[start:a] + str(attrs) + text[b:start + len(opener)]
            replacement = opener + replacement + lines[-1]
    elif font is not None:
        attrs.add_class('sized')
        attrs.set('data-body-size', f'{font}px', quote=True)
        replacement = wrap(replacement, 0, len(replacement), attrs, nl)

    return replace_body(text, base, found, replacement)


def replace_body(text: str, base: str, found: list, replacement: str) -> tuple[str, dict]:
    """Keep slide boundaries and neighboring blocks intact when editing or deleting."""
    start, end = found[0][0].start, found[-1][0].end
    nl = newline_of(text)
    if not replacement and text.startswith(nl, end):
        end += len(nl)
    new = text[:start] + replacement + text[end:]
    before = dump_map(text, base)
    after = dump_map(new, base)
    if [(s['s'], s['id']) for s in before['slides']] != [(s['s'], s['id']) for s in after['slides']]:
        raise EditError('This change would alter the slide structure.')
    left = before['blocks'].index(found[0][1])
    right = len(before['blocks']) - left - len(found)
    blocks = after['blocks']
    # Replacing a paragraph and list with one wrapper shifts subsequent ordinals.
    def neighbors(items: list[dict]) -> list[tuple]:
        return [(b['s'], b['k'], b['fp']) for b in items[len(items) - right:]]

    count = len(blocks) - left - right
    if ((count < 1 if replacement else count != 0) or blocks[:left] != before['blocks'][:left]
            or neighbors(blocks) != neighbors(before['blocks'])):
        raise EditError('This change would affect another block.')
    return new, {'summary': 'body updated' if replacement else 'block deleted'}


def apply_edit(text, req, base=DECK):
    """new text of slides.qmd after the requested edit, and a one-line summary"""
    op = req.get('op')
    if req.get('k') == ['title']:
        return edit_title(text, req, base)
    if op not in ('size', 'place', 'auto', 'reset'):
        raise EditError(f'Unknown edit "{op}".')
    found = resolve(text, req, base)
    nl = newline_of(text)
    first, e = found[0]
    start, end = first.start, found[-1][0].end
    kinds = {x['k'] for _, x in found}

    def placed(a):
        a.place(px(req['top']), px(req['left']), px(req['width'], 1, 4000))

    # a column of a .columns block: only its width="N%"
    if req.get('col') is not None:
        if op != 'size':
            raise EditError('A column can only be resized.')
        cols = child_column_lines(text, first)
        n = int(req['col'])
        if first.kind != 'div' or n >= len(cols):
            raise EditError('Couldn\'t find this column in slides.qmd.')
        a0, a1, at = div_attrs_span(text, cols[n])
        at.set('width', pct(req['pct']), quote=True)
        return text[:a0] + str(at) + text[a1:], f'column {n + 1} width {pct(req["pct"])}'

    # an image: its own {...}
    if len(found) == 1 and kinds <= {'image', 'figure'} and first.kind == 'para':
        a0, a1, at, braces = image_attrs_span(text, start, end)
        if op == 'size' or op == 'auto':
            at.clear_position()
            at.add_class('nostretch')
            at.set('width', pct(req['pct']), quote=True)
            what = f'image width {pct(req["pct"])}'
        elif op == 'place':
            at.remove('fig-align')
            at.add_class('nostretch')
            placed(at)
            what = f'image at {req["left"]},{req["top"]}'
        else:
            at.clear_position()
            at.remove('width')
            what = 'image reset'
        new = '' if at.empty() else str(at)
        return text[:a0] + new + text[a1:], what

    # a fenced div (including a .sized wrapper written earlier): its ::: line
    if len(found) == 1 and first.kind == 'div':
        a0, a1, at = div_attrs_span(text, first.start)
        if op == 'size' or op == 'auto':
            if at.has_class('absolute'):
                at.clear_position()
                at.remove('width')
            at.set_style_width(pct(req['pct']))
            what = f'width {pct(req["pct"])}'
        elif op == 'place':
            at.remove_style_width()
            placed(at)
            what = f'placed at {req["left"]},{req["top"]}'
        else:
            had = at.get('style') is not None or at.has_class('absolute') or at.get('data-body-size') is not None
            at.remove('data-body-size')
            at.remove_style_width()
            if at.has_class('absolute'):
                at.clear_position()
                at.remove('width')
            if not had:
                raise EditError('Nothing to reset: this block has no width or position set.')
            what = 'reset'
            if at.classes() == ['sized'] and len(at.tokens) == 1:
                # remove the wrapper edit mode added: its first and last line
                lines = text[first.start:first.end].splitlines(keepends=True)
                inner = ''.join(lines[1:-1])
                return text[:first.start] + inner + text[first.end:], 'reset (wrapper removed)'
        return text[:a0] + str(at) + text[a1:], what

    # anything else: wrap it in a ::: {.sized} div
    if op in ('reset', 'auto') and op == 'reset':
        raise EditError('Nothing to reset: this block has no width or position set.')
    if any(c.kind in ('header', 'hr', 'def') for c, _ in found) or kinds & {'notes', 'header', 'comment'}:
        raise EditError('This block can\'t be resized.')
    at = Attrs('.sized')
    if op == 'place':
        placed(at)
        what = f'wrapped, placed at {req["left"]},{req["top"]}'
    else:
        at.set_style_width(pct(req['pct']))
        what = f'wrapped, width {pct(req["pct"])}'
    return wrap(text, start, end, at, nl), what


def write_atomic(path, data):
    tmp = path + '.edit-tmp'
    with open(tmp, 'wb') as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    try:
        shutil.copymode(path, tmp)
    except OSError:
        pass
    os.replace(tmp, path)


def panel_map(text: str, base: str) -> tuple[list[dict], list[dict]]:
    """Locate top-level slides and blocks without splitting fenced code or notes."""
    source = dump_map(text, base)
    parts = chunks(text)
    slides, blocks = [], []
    for slide in source["slides"]:
        if slide["s"] == 0:
            continue
        index = slide.get("chunk", -1)
        if not 0 <= index < len(parts) or parts[index].kind not in ("header", "hr"):
            raise EditError("This slide has no separate heading or divider in slides.qmd.")
        start = parts[index].start
        if slides:
            if slides[-1]["start"] >= start:
                raise EditError("Several slides share a source block.")
            slides[-1]["end"] = start
        slides.append(
            {
                "s": slide["s"],
                "id": slide["id"],
                "start": start,
                "end": len(text),
                "level": 1 if re.match(r"#(?:\s|$)", text[start : start + 2]) else 2,
            }
        )
    for block in source["blocks"]:
        index = block.get("chunk", -1)
        if 0 <= index < len(parts):
            part = parts[index]
            blocks.append({"s": block["s"], "b": block["b"], "start": part.start, "end": part.end})
    return slides, blocks


def panel_read(text: str, start: int, end: int, slides: list[dict], blocks: list[dict]) -> dict:
    """Translate source offsets into UTF-16 positions in an LF-only textarea."""
    ranges = []
    for items in (slides, blocks):
        ranges.append([row.copy() for row in items if start <= row["start"] < row["end"] <= end])
    offsets = {pos for items in ranges for row in items for pos in (row["start"], row["end"])}
    positions = {}
    prev, units = start, 0
    for pos in sorted(offsets):
        units += len(text[prev:pos].replace("\r\n", "\n").encode("utf-16-le")) // 2
        positions[pos] = units
        prev = pos
    for items in ranges:
        for row in items:
            row["start"], row["end"] = positions[row["start"]], positions[row["end"]]
    return {
        "ok": True,
        "changed": False,
        "text": text[start:end].replace("\r\n", "\n"),
        "slides": ranges[0],
        "blocks": ranges[1],
    }


def move_slide(text: str, slides: list[dict], req: dict, base: str) -> str:
    """Move a complete section or one child, leaving the front matter fixed."""
    target = req.get("target")
    if (
        req["s"] <= 0
        or type(target) is not int
        or not 1 <= target <= len(slides)
        or type(req.get("after")) is not bool
    ):
        raise EditError("Choose a slide other than the cover.")
    src, dest = req["s"] - 1, target - 1
    stop = src + 1
    if slides[src]["level"] == 1:
        while stop < len(slides) and slides[stop]["level"] == 2:
            stop += 1
        while dest > 0 and slides[dest]["level"] == 2:
            dest -= 1
        if req["after"]:
            dest += 1
            while dest < len(slides) and slides[dest]["level"] == 2:
                dest += 1
    elif req["after"] or slides[dest]["level"] == 1:
        dest += 1
    if src <= dest <= stop:
        return text
    order = slides.copy()
    moving = order[src:stop]
    del order[src:stop]
    if dest > stop:
        dest -= stop - src
    order[dest:dest] = moving
    # Leave the separators at their original positions even if the last slide has no newline.
    pieces = [text[: slides[0]["start"]]]
    for original, item in zip(slides, order):
        prior = text[original["start"] : original["end"]]
        pieces.append(text[item["start"] : item["end"]].rstrip("\r\n"))
        pieces.append(prior[len(prior.rstrip("\r\n")) :])
    updated = "".join(pieces)
    if [s["id"] for s in panel_map(updated, base)[0]] != [s["id"] for s in order]:
        raise EditError("This move changes slide boundaries or links.")
    return updated


def edit_source(text: str, req: dict, base: str) -> tuple[str, dict]:
    """Read or change the whole deck, front matter or one source slide."""
    slides, blocks = panel_map(text, base)
    s, op = req["s"], req["op"]
    if s < -1 or s > len(slides) or (s > 0 and slides[s - 1]["id"] != req.get("id")):
        raise EditError("The slide does not match slides.qmd.")
    if op == "move-slide":
        return move_slide(text, slides, req, base), {"summary": "slides reordered"}
    start, end = 0, len(text)
    if s == 0:
        lines = text.splitlines(keepends=True)
        end = len("".join(lines[: front_matter_end(lines)]))
        if not end:
            raise EditError("No YAML cover found.")
    elif s > 0:
        start, end = slides[s - 1]["start"], slides[s - 1]["end"]
    if op == "read-source":
        return text, panel_read(text, start, end, slides, blocks)
    raw = req.get("text")
    if not isinstance(raw, str) or not raw.strip() or "\x00" in raw:
        raise EditError("Enter slide source before applying.")
    nl = newline_of(text)
    value = raw.replace("\r\n", "\n").replace("\r", "\n").replace("\n", nl)
    if end < len(text) and not value.endswith(nl):
        value += nl if s == 0 else nl * 2
    if s == 0:
        lines = value.splitlines(keepends=True)
        if not front_matter_end(lines) or any(line.strip() for line in lines[front_matter_end(lines) :]):
            raise EditError("Only edit the YAML front matter on the cover.")
    new = text[:start] + value + text[end:]
    if new == text:
        return text, {}
    if s > 0:
        heading, _, rest = value.partition(nl)
        if not re.match(r"^#{1,2}(?:\s|$)", heading) and not HR.fullmatch(heading):
            raise EditError("Keep the slide heading or separator.")
        # Pin an implicit slide link when the heading is renamed.
        if (
            req["id"]
            and heading != text[start:end].splitlines()[0]
            and heading.startswith("#")
            and not re.search(r"\{[^{}]*#[^{}]+\}\s*$", heading)
        ):
            attrs = re.search(r"\s+\{(?:\.|-|[\w:-]+=)[^{}]*\}\s*$", heading)
            if attrs:
                pos = heading.index("{", attrs.start()) + 1
                heading = heading[:pos] + "#" + req["id"] + " " + heading[pos:]
            else:
                heading += " {#" + req["id"] + "}"
            new = text[:start] + heading + (nl + rest if nl in value else "") + text[end:]
    after = panel_map(new, base)[0]
    if s >= 0 and (
        len(after) != len(slides) or any(a["id"] != b["id"] for a, b in zip(after, slides) if b["s"] != s)
    ):
        raise EditError("Use overview to change multiple slides.")
    return new, {"summary": "source updated"}


def edit_theme(text: str, colors: object) -> str:
    """Replace the single-line slides-colors map without reformatting other YAML."""
    fields = {"overview", "slide", "heading", "body", "accent", "animation"}
    fields.update({"dark" + key.capitalize() for key in fields})
    if not isinstance(colors, dict):
        raise EditError("Expected a theme color map.")
    for key, value in colors.items():
        if isinstance(value, str):
            if key in fields and re.fullmatch(r"#[a-fA-F0-9]{6}", value):
                continue
            if key == "mode" and value in {"dark", "light", "overview-dark", "slides-dark"}:
                continue
            if key in {"background", "slides"} and re.fullmatch(r"[a-z0-9-]+", value):
                continue
        raise EditError(f"Invalid theme setting: {key}.")

    lines = text.splitlines(keepends=True)
    end = front_matter_end(lines)
    if not end:
        raise EditError("No YAML front matter found.")
    matches = [i for i in range(1, end - 1) if lines[i].startswith("slides-colors:")]
    index = matches[0] if matches else end - 1
    if len(matches) > 1 or (matches and not re.fullmatch(r"slides-colors: *\{.*\}", lines[index].rstrip())):
        raise EditError("Use one inline slides-colors map in the YAML front matter.")
    replacement = []
    if colors:
        settings = json.dumps(colors, separators=(",", ":"))
        replacement.append(f"slides-colors: {settings}{newline_of(text)}")
    lines[index : index + len(matches)] = replacement
    return "".join(lines)


class Editor:
    """edits, undo and redo of one slides.qmd; run(req) -> (HTTP status, JSON reply)"""
    LIMIT = 100

    def __init__(self, path, base=DECK):
        self.path, self.base = path, base
        self.lock = threading.Lock()
        self.undo, self.redo = [], []     # (bytes before, bytes after, summary)

    def run(self, req):
        if not isinstance(req, dict):
            return 400, {'ok': False, 'error': 'Malformed edit request.'}
        op = req.get('op')
        if op not in ('undo', 'redo'):
            try:
                assert isinstance(req.get('hash'), str)
                if op != 'theme':
                    assert isinstance(req.get('s'), int) and isinstance(req.get('id', ''), str)
                if op not in ('read-source', 'source', 'move-slide', 'theme'):
                    assert all(isinstance(req.get(k), list) and len(req[k]) == len(req['b']) > 0 for k in ('b', 'k', 'fp'))
            except (AssertionError, TypeError):
                return 400, {'ok': False, 'error': 'Malformed edit request.'}
        with self.lock:
            try:
                with open(self.path, 'rb') as f:
                    data = f.read()
                if op in ('undo', 'redo'):
                    return self._history(op, data)
                if sha1(data) != req['hash']:
                    raise EditError('slides.qmd has changed since this page was rendered (saved in an editor?). '
                                    'Rebuild and reload the slides. Nothing was changed.')
                text = data.decode('utf-8')
                if op in ('read-source', 'source', 'move-slide'):
                    new, result = edit_source(text, req, self.base)
                    if op == 'read-source':
                        return 200, result
                    summary = result.get('summary', 'no change')
                elif op == 'theme':
                    new, summary = edit_theme(text, req.get('colors')), 'theme colors updated'
                elif op in ('body', 'read-body', 'delete'):
                    new, result = edit_body(text, req, self.base)
                    if op == 'read-body':
                        return 200, result
                    summary = result['summary']
                else:
                    new, summary = apply_edit(text, req, self.base)
                with open(self.path, 'rb') as f:       # changed while we worked: don't overwrite it
                    if sha1(f.read()) != req['hash']:
                        raise EditError('slides.qmd changed during the edit. Nothing was changed.')
                if op == 'read-title':
                    return 200, {'ok': True, 'changed': False, 'title': summary}
                if new == text:
                    return 200, {'ok': True, 'summary': 'no change', 'changed': False}
                new = new.encode('utf-8')
                write_atomic(self.path, new)
                self.undo = (self.undo + [(data, new, summary)])[-self.LIMIT:]
                self.redo = []
                return 200, {'ok': True, 'summary': summary, 'changed': True}
            except EditError as e:
                return 409, {'ok': False, 'error': str(e)}
            except Exception as e:  # noqa: BLE001
                return 500, {'ok': False, 'error': f'Edit failed: {e}'}

    def _history(self, op, data):
        stack, other = (self.undo, self.redo) if op == 'undo' else (self.redo, self.undo)
        if not stack:
            raise EditError('Nothing to undo.' if op == 'undo' else 'Nothing to redo.')
        before, after, summary = stack[-1]
        expect, write = (after, before) if op == 'undo' else (before, after)
        if data != expect:
            self.undo, self.redo = [], []
            raise EditError('slides.qmd has been changed outside edit mode since, so edit mode\'s undo history '
                            'no longer applies (it is cleared). Use your editor\'s undo. Nothing was changed.')
        write_atomic(self.path, write)
        other.append(stack.pop())
        word = 'Undone' if op == 'undo' else 'Redone'
        return 200, {'ok': True, 'summary': f'{word}: {summary}', 'changed': True,
                     'undo': len(self.undo), 'redo': len(self.redo)}
