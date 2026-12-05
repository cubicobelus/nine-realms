"""Smoke test: every page loads at desktop and phone size with no page errors and no failed requests.

Run from the repo root:  python tests/smoke.py
Needs: pip install playwright (drives the installed Microsoft Edge; no browser download).
Passing prints "smoke: all N checks passed" and exits 0.
"""
import functools, http.server, os, sys, threading
from playwright.sync_api import sync_playwright

PAGES = ["index.html", "classic.html"]
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SIZES = {"desktop": dict(viewport={"width": 1280, "height": 720}),
         "phone": dict(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)}


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def main():
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{srv.server_address[1]}/"
    failures, checks = [], 0
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="msedge")
        for page_name in PAGES:
            for size, opts in SIZES.items():
                checks += 1
                ctx = browser.new_context(**opts)
                page = ctx.new_page()
                problems = []
                page.on("pageerror", lambda e: problems.append(f"page error: {e}"))
                page.on("requestfailed", lambda r: problems.append(f"failed request: {r.url}"))
                page.on("response", lambda r: problems.append(f"HTTP {r.status}: {r.url}") if r.status >= 400 else None)
                page.goto(base + page_name, wait_until="load")
                page.wait_for_timeout(2500)
                if not page.title():
                    problems.append("page has no title")
                for msg in problems:
                    failures.append(f"{page_name} ({size}): {msg}")
                ctx.close()
        browser.close()
    srv.shutdown()
    if failures:
        print("\n".join(failures))
        print(f"smoke: {len(failures)} problem(s) in {checks} checks")
        sys.exit(1)
    print(f"smoke: all {checks} checks passed")


if __name__ == "__main__":
    main()
