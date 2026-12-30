"""Helper for the live preview, started by .slides-reveal/scripts/preview.sh on the preview port + 1.

GET /single-html   (export panel, P) builds the single self-contained HTML from the current
                   slides.qmd (.slides-reveal/scripts/export.sh --html-to <temporary file>), returns it and
                   deletes the temporary file, working offline by default (/single-html?online=1:
                   math and background load from CDNs), so no built copy is ever kept.
POST /edit         (edit mode, E: .slides-reveal/theme/edit-layout.html) writes one block's width or position
                   into slides.qmd (.slides-reveal/scripts/qmd_blocks.py), or undoes / redoes such a write
                   ({"op": "undo"} / {"op": "redo"}: Cmd+Z, Cmd+Y). Refused, with the reason, when the page
                   was rendered from another version of slides.qmd (saved in an editor since) or
                   the block can't be matched exactly; the file is then left untouched.
Listens on 127.0.0.1 only, and answers only the deck's own preview page (Origin
http://localhost:<preview port> or http://127.0.0.1:<preview port>).

usage: python3 .slides-reveal/scripts/deck-server.py <port> <preview port>
"""
import http.client
import json
import os
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

sys.dont_write_bytecode = True            # no __pycache__ in .slides-reveal/scripts/
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import qmd_blocks                         # noqa: E402

PORT, PREVIEW = int(sys.argv[1]), int(sys.argv[2])
DECK = os.path.abspath(os.path.join(os.path.dirname(__file__), "../.."))
QMD = os.path.join(DECK, os.environ.get('DECK_QMD', 'slides.qmd'))
ORIGINS = {f'http://localhost:{PREVIEW}', f'http://127.0.0.1:{PREVIEW}'}
HOSTS = {f'localhost:{PORT}', f'127.0.0.1:{PORT}'}
LOCK = threading.Lock()          # one build at a time
EDITOR = qmd_blocks.Editor(QMD, DECK)   # edits, undo and redo, one at a time


class Handler(BaseHTTPRequestHandler):
    def cors(self):
        origin = self.headers.get('Origin', '')
        if origin in ORIGINS:
            self.send_header('Access-Control-Allow-Origin', origin)
        self.send_header('Cache-Control', 'no-store')

    def reply(self, code, body, ctype='text/plain; charset=utf-8'):
        self.send_response(code)
        self.cors()
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def json_reply(self, code, obj):
        self.reply(code, json.dumps(obj).encode(), 'application/json')

    def do_OPTIONS(self):
        if self.headers.get('Origin', '') not in ORIGINS:
            return self.reply(403, b'forbidden')
        self.send_response(204)
        self.cors()
        self.send_header('Access-Control-Allow-Methods', 'POST')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.send_header('Content-Length', '0')
        self.end_headers()

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path == '/ping':
            return self.reply(200, b'ok')
        if url.path != '/single-html':
            return self.reply(404, b'not found')
        if self.headers.get('Origin', '') not in ORIGINS:
            return self.reply(403, b'forbidden')
        with LOCK:
            fd, out = tempfile.mkstemp(suffix='.html')
            os.close(fd)
            try:
                online = parse_qs(url.query).get('online') == ['1']
                cmd = ['bash', '.slides-reveal/scripts/export.sh', '--html-to', out] + (['--online'] if online else [])
                run = subprocess.run(cmd, cwd=DECK,
                                     capture_output=True, text=True)
                if run.returncode != 0:
                    return self.reply(500, (run.stderr or run.stdout or 'build failed').encode())
                with open(out, 'rb') as f:
                    body = f.read()
            finally:
                os.remove(out)
        self.reply(200, body, 'text/html; charset=utf-8')

    def do_POST(self):
        if urlsplit(self.path).path != '/edit':
            return self.reply(404, b'not found')
        if self.headers.get('Origin', '') not in ORIGINS or self.headers.get('Host', '') not in HOSTS:
            return self.reply(403, b'forbidden')
        if self.headers.get('Content-Type', '').split(';')[0].strip() != 'application/json':
            return self.reply(415, b'expected application/json')
        size = int(self.headers.get('Content-Length') or 0)
        if not 0 < size <= 16 * 1024 * 1024:
            return self.reply(413, b'request too large')
        try:
            req = json.loads(self.rfile.read(size))
        except ValueError:
            return self.json_reply(400, {'ok': False, 'error': 'Malformed edit request.'})
        # Preview and local files share one writer and undo history.
        if os.environ.get("SLIDES_FILE_EDITOR") and isinstance(req, dict):
            target = urlsplit(os.environ["SLIDES_FILE_EDITOR"])
            connection = http.client.HTTPConnection("127.0.0.1", target.port, timeout=180)
            connection.request("POST", target.path, json.dumps({
                **req, "path": os.path.join(DECK, "slides.html"), "preview": True,
            }), {"Origin": "null", "Content-Type": "application/json"})
            response = connection.getresponse()
            code, res = response.status, json.loads(response.read())
            connection.close()
        else:
            code, res = EDITOR.run(req)
        if "title" in res or "text" in res:
            return self.json_reply(code, res)
        where = f'{req.get("id")}, ' if isinstance(req, dict) and req.get('id') else ''
        print(f'edit: {where}{res["summary"]}' if res.get('ok') else f'edit refused: {res["error"]}', flush=True)
        self.json_reply(code, res)

    def log_message(self, *args):
        pass


ThreadingHTTPServer(('127.0.0.1', PORT), Handler).serve_forever()
