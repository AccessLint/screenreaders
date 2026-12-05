#!/bin/bash
set -euo pipefail

smoke=$(cd "$(dirname "$0")" && pwd)
package=$(dirname "$smoke")
results=$1
scratch=$(mktemp -d)
server=
cleanup() {
  if [ -n "$server" ]; then
    kill "$server" 2>/dev/null || true
    wait "$server" 2>/dev/null || true
  fi
  rm -rf "$scratch"
}
trap cleanup EXIT
mkdir -p "$results/runs" "$scratch/package" "$scratch/install"

npm pack "$package" --pack-destination "$scratch/package"
(cd "$scratch/install" && npm install --offline --ignore-scripts --no-audit --no-fund ../package/*.tgz)
voiceover="$scratch/install/node_modules/.bin/voiceover"
"$voiceover" --help
if "$voiceover" open file:///tmp/example; then
  echo "Expected file URLs to be rejected" >&2
  exit 1
fi

python3 - "$smoke" "$scratch/port" > "$results/http.log" 2>&1 <<'PY' &
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import sys

handler = partial(SimpleHTTPRequestHandler, directory=sys.argv[1])
with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
    Path(sys.argv[2]).write_text(str(server.server_port))
    server.serve_forever()
PY
server=$!
for _ in {1..30}; do
  if [ -s "$scratch/port" ]; then break; fi
  kill -0 "$server"
  sleep 0.1
done
url="http://127.0.0.1:$(cat "$scratch/port")/fixture.html"
curl --fail --silent --show-error "$url" >/dev/null
if ! TMPDIR="$results/runs" "$voiceover" open "$url" | tee "$results/transcript.json"; then
  find "$results/runs" -name xcodebuild.log -exec tail -n 100 {} \;
  exit 1
fi
node - "$results/transcript.json" "$url" <<'NODE'
const assert = require('node:assert/strict');
const fs = require('node:fs');
const result = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
assert.equal(result.url, process.argv[3]);
assert.equal(result.voiceOverRestored, true);
assert(
  result.utterances.some((speech) => /bluejay/i.test(speech)),
  'VoiceOver did not announce the Safari fixture: ' + JSON.stringify(result),
);
NODE
