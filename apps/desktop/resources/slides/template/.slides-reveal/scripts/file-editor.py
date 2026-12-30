"""Local slides.html editing. Quarto calls --start once per render.

Only the file with the random edit URL can use this loopback server. It
accepts edits and rebuilds for one fixed source path and never serves deck files.
"""

import json
import os
import re
import secrets
import subprocess
import sys
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

sys.dont_write_bytecode = True
import qmd_blocks

DECK = Path.cwd()
HTML = DECK / "slides.html"
SOURCE = DECK / "slides.qmd"


def start() -> None:
    """Return the new helper URL to the Lua filter once the socket is ready."""
    process = subprocess.Popen(
        [sys.executable, __file__, "--serve"],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
        text=True,
    )
    address = process.stdout.readline().strip()
    if not address:
        sys.exit("Could not start the local slides.html editor.")
    print(address)


class EditorServer(HTTPServer):
    """Keep the edit history and address tied to this deck and process."""

    def __init__(self) -> None:
        super().__init__(("127.0.0.1", 0), Handler)
        self.host = f"127.0.0.1:{self.server_port}"
        self.endpoint = "/" + secrets.token_urlsafe(32)
        self.address = f"http://{self.host}{self.endpoint}"
        self.editor = qmd_blocks.Editor(str(SOURCE), str(DECK))
        self.last_edit = time.monotonic()
        self.timeout = 15
        self.replaced = False
        self.stamp = 0
        self.rendered_hash = ""

    def version(self) -> str:
        """Check whether another render replaced the local page."""
        if not HTML.is_file():
            return ""
        stamp = HTML.stat().st_mtime_ns
        if stamp != self.stamp:
            data = HTML.read_bytes()
            match = re.search(rb'window.EDIT_SRC = \{hash: "([a-f0-9]+)"', data)
            if match:
                self.rendered_hash = match[1].decode()
                self.replaced = self.address.encode() not in data
            self.stamp = stamp
        return self.rendered_hash


class Handler(BaseHTTPRequestHandler):
    """Permit only local-file requests to this render's private endpoint."""

    server: EditorServer
    timeout = 10

    def authorized(self) -> bool:
        """A null origin alone does not identify a local file."""
        return (
            self.headers.get("Host") == self.server.host
            and self.headers.get("Origin") == "null"
            and self.path == self.server.endpoint
        )

    def reply(self, status: int, result: dict) -> None:
        """Return a JSON response readable by the local file."""
        self.send_response(status)
        self.send_header("Access-Control-Allow-Origin", "null")
        self.send_header("Access-Control-Allow-Methods", "POST")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(json.dumps(result).encode())

    def do_OPTIONS(self) -> None:
        """Allow the browser's preflight for JSON edits."""
        if not self.authorized():
            return self.send_error(403)
        self.reply(200, {})

    def do_POST(self) -> None:
        """Serialize edits and finish rendering before the browser reloads."""
        if not self.authorized():
            return self.send_error(403)
        if self.headers.get_content_type() != "application/json":
            return self.send_error(415)
        size = int(self.headers.get("Content-Length", "0"))
        if not 0 < size <= 16 * 1024 * 1024:
            return self.send_error(413)
        request = json.loads(self.rfile.read(size))
        # Never use the browser's path as the write target. A copied HTML
        # file can still contain the original helper URL and source hash.
        if not isinstance(request, dict) or not isinstance(request.get("path"), str):
            return self.send_error(400)
        page = Path(request.pop("path")).resolve()
        if page != HTML:
            return self.reply(
                409,
                {
                    "ok": False,
                    "error": "This file belongs to another deck. Run slides in this folder and reload.",
                },
            )
        if request == {"op": "status"}:
            return self.reply(
                200,
                {"hash": self.server.version(), "replaced": self.server.replaced},
            )
        self.server.last_edit = time.monotonic()
        if request == {"op": "ping"}:
            return self.reply(200, {"ok": True})
        self.server.version()
        if self.server.replaced:
            return self.reply(
                409, {"ok": False, "error": "The editor restarted. Reload this file."}
            )
        preview = request.pop("preview", False)
        rebuild = request == {"op": "rebuild"} and not preview
        if rebuild:
            status, result = 200, {"ok": True}
        else:
            status, result = self.server.editor.run(request)
        # Quarto preview watches the source and performs its own render.
        if rebuild or (result.get("changed") and not preview):
            run = subprocess.run(
                ["quarto", "render", "slides.qmd", "--quiet"],
                env={
                    **os.environ,
                    "SLIDES_FILE_EDITOR": self.server.address,
                },
                check=False,
                capture_output=True,
                text=True,
            )
            if run.returncode:
                return self.reply(
                    500,
                    {
                        "ok": False,
                        "error": ("" if rebuild else "Saved slides.qmd. ")
                        + "Rebuild failed. Run slides to see the full error. "
                        + run.stderr[-300:],
                    },
                )
        self.reply(status, result)


def serve() -> None:
    """Stop after the deck is removed, replaced, or idle for eight hours."""
    with EditorServer() as server:
        print(server.address, flush=True)
        sys.stdout.close()
        started = server.last_edit
        replaced_at = None
        while SOURCE.exists() and time.monotonic() - server.last_edit < 8 * 3600:
            # Allow the first render to finish. Later renders replace the URL.
            if time.monotonic() - started > 30:
                if not HTML.exists():
                    return
                server.version()
                if server.replaced:
                    # Let open tabs see the replacement before retiring.
                    replaced_at = replaced_at or time.monotonic()
                    if time.monotonic() - replaced_at > 15:
                        return
            server.handle_request()


if __name__ == "__main__":
    if sys.argv[1] == "--start":
        start()
    elif sys.argv[1] == "--serve":
        serve()
