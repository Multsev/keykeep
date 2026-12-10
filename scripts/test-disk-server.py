"""Loopback-only Disk REST fixture shared by macOS UI and Android instrumentation."""
import hashlib
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlencode, urlsplit

PORT = 18769
files = {}
folders = {"disk:"}
lock = threading.Lock()


class Disk(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def handle_request(self):
        parsed = urlsplit(self.path)
        params = parse_qs(parsed.query)
        path = params.get("path", [""])[0].rstrip("/")
        if parsed.path.startswith("/resources") and self.headers.get("Authorization") != "OAuth keykeep-qa-loopback-only":
            return 401, {}
        if parsed.path == "/resources/files":
            offset = int(params.get("offset", ["0"])[0])
            limit = int(params.get("limit", ["1000"])[0])
            return 200, {"items": [{"path": key} for key in sorted(files)[offset:offset+limit]], "limit": limit}
        if parsed.path == "/resources":
            if self.command == "PUT":
                if path in folders:
                    return 409, {}
                folders.add(path)
                return 201, {}
            if self.command == "DELETE":
                folders.discard(path)
                files.pop(path,None)
                return 204, {}
            if path in files:
                data = files[path]
                return 200, {"sha256": hashlib.sha256(data).hexdigest(), "size": len(data), "modified": "2026-12-03T00:00:00Z"}
            if path in folders:
                items = [{"name": k.rsplit("/", 1)[1], "type": "file" if k in files else "dir"}
                         for k in sorted(set(files) | folders) if k.rpartition("/")[0] == path]
                offset = int(params.get("offset", ["0"])[0])
                return 200, {"_embedded": {"total": len(items), "items": items[offset:offset+200]}}
            return 404, {}
        if parsed.path in ("/resources/download", "/resources/upload"):
            return 200, {"href": f"http://127.0.0.1:{PORT}/transfer?" + urlencode({"path": path,"overwrite":params.get("overwrite",["false"])[0]})}
        if parsed.path == "/transfer":
            if self.command == "PUT":
                if path in files and params.get("overwrite") != ["true"]:
                    return 409, {}
                files[path] = self.rfile.read(int(self.headers["Content-Length"]))
                return 201, {}
            if path in files:
                return 200, files[path]
        return 404, {}

    def respond(self):
        with lock:
            code, data = self.handle_request()
        if not isinstance(data, bytes):
            data = json.dumps(data).encode()
        print(self.command, urlsplit(self.path).path, code, flush=True)
        self.send_response(code)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    do_GET = do_PUT = do_DELETE = respond


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", PORT), Disk).serve_forever()
