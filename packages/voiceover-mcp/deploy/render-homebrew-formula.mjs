import { readFileSync } from 'node:fs';

const [artifact, version, digest] = process.argv.slice(2);
const url = URL.parse(artifact ?? '');
if (url?.protocol !== 'https:' || url.username || url.password || url.hash ||
  !/^\d+\.\d+\.\d+$/.test(version ?? '') || !/^[a-f0-9]{64}$/.test(digest ?? '') ||
  /["\\#]/.test(url.href)) {
  throw new Error('Usage: node render-homebrew-formula.mjs HTTPS_ARTIFACT_URL VERSION SHA256');
}

const template = readFileSync(new URL('voiceover-mcp.rb.in', import.meta.url), 'utf8');
process.stdout.write(
  template.replace('@ARTIFACT@', url.href).replace('@VERSION@', version).replace('@SHA256@', digest),
);
