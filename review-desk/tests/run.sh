#!/bin/sh
# Checks the reviewer skill's scripts, then builds a local copy of the page around a stand-in for Claude's page
# runtime, serves it, and runs the browser tests.
# Needs Node with Playwright available (require('playwright')) and python3. No network, no real GitHub, Slack or Jira.
set -e
T="$(cd "$(dirname "$0")" && pwd)"
P="$T/../page"
mkdir -p "$T/site" "$T/out"
# The reviewer skill's scripts first: the two-pass order and each rule, on a made-up PR.
python3 "$T/skill_test.py"
python3 "$T/collect_test.py"
cp "$P"/*.js "$P/config.json" "$T/mock.js" "$T/site/"
# The artifact publisher wraps index.html in a document like this one; the stand-in runtime is loaded first.
{ printf '<!doctype html><html><head><meta charset=utf8><meta name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover"><style>:root{color-scheme:light;box-sizing:border-box}body{margin:0;padding:0;font:14px -apple-system,BlinkMacSystemFont,sans-serif;background:#fff;color:#000}img{max-width:100%%}[hidden]:not([hidden=until-found i]){display:none!important}</style><script src="mock.js"></script></head><body>\n'; cat "$P/index.html"; printf '</body></html>'; } > "$T/site/index.html"
(cd "$T/site" && exec python3 -m http.server 8765 >/dev/null 2>&1) &
SERVER=$!
trap 'kill $SERVER 2>/dev/null' EXIT
sleep 1
cd "$T/out"
node "$T/test.js"
for c in "$T"/checks/*.js; do echo "== $(basename "$c")"; node "$c"; done
