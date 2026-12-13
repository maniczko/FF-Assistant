/**
 * FF-140 / FF-142 secret & sensitive-artifact guard for CI and release gates.
 * Scans tracked/workspace text files (excluding fixtures labeled mock/test/synthetic)
 * to ensure no live OpenAI keys, Notion integration tokens, GitHub PATs, private keys, or DPAPI blobs are present.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const SKIP_DIRS = new Set(['.git', 'node_modules', '.tmp-premium-gui', '.tmp-qa-smoke', '.ci-premium-gui', '.ci-qa-smoke']);
const TEXT_EXT = /\.(?:mjs|js|cjs|ps1|cmd|bat|json|md|yml|yaml|txt)$/i;

const FORBIDDEN_FILES = /\.(?:dpapi|pfx|p12|key|pem)$|^\.env(?:\.(?!example$).*)?$/i;
const REAL_SECRET_PATTERNS = [
  { name: 'OpenAI API key', re: /\bsk-(?:proj|live|svcacct)-[A-Za-z0-9_-]{20,}/g },
  { name: 'GitHub PAT/OAuth token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g },
  { name: 'Private key header', re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
  { name: 'Live Notion token', re: /\bntn_[A-Za-z0-9]{30,}/g }
];

const ALLOW_TEST_MARKER = /(?:test|mock|demo|fake|synthetic|example|placeholder|redacted|SPEC-|123456)/i;

const findings = [];

function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    if (entry.name.startsWith('.ff011-test-')) continue;
    const full = join(dir, entry.name);
    const rel = relative(root, full).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      walk(full);
      continue;
    }
    if (FORBIDDEN_FILES.test(entry.name)) {
      findings.push(`Forbidden secret/credential file in workspace: ${rel}`);
      continue;
    }
    if (!TEXT_EXT.test(entry.name)) continue;
    const st = statSync(full);
    if (st.size > 2_000_000) continue;
    const raw = readFileSync(full, 'utf8');
    const lines = raw.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (const pat of REAL_SECRET_PATTERNS) {
        pat.re.lastIndex = 0;
        if (pat.re.test(line) && !ALLOW_TEST_MARKER.test(line)) {
          findings.push(`Potential ${pat.name} at ${rel}:${i + 1}`);
        }
      }
    }
  }
}

walk(root);

if (findings.length > 0) {
  console.error('Secret guard FAILED:\n' + findings.join('\n'));
  process.exit(1);
}
console.log('Secret & artifact hygiene PASS: 0 tokens, keys, or credential blobs in repository');
