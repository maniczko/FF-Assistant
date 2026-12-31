import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..', '..');
const read = rel => readFileSync(resolve(ROOT, rel), 'utf8');

test('FF-RA-03: WpfNotification compiles motion XML transform in C# and caches interop DLL by SHA-256 hash', () => {
  const wpf = read('apps/desktop-windows-test/WpfNotification.ps1');
  assert.match(wpf, /public static class FfWpfMotionXml\b/);
  assert.match(wpf, /\[FfWpfMotionXml\]::Transform\(\$Xaml, \$HoverMs\)/);
  assert.match(wpf, /ff-wpf-interop-/);
  assert.match(wpf, /-OutputAssembly \$tmpDll -OutputType Library/);
  assert.match(wpf, /Assembly\]::LoadFrom\(\$dllPath\)/);
});

test('FF-RA-06: FirefliesTranscriptTokens enables O(K_tail) tail-walk by default for long meetings (>=20 rows) with =0 opt-out', () => {
  const tokens = read('scripts/FirefliesTranscriptTokens.ps1');
  assert.match(tokens, /\$tailWalkForceOn\s*=\s*\(\[string\]\$env:FF_CAPTURE_TAIL_WALK -eq '1'\)/);
  assert.match(tokens, /\$tailWalkDisabled\s*=\s*\(\[string\]\$env:FF_CAPTURE_TAIL_WALK -eq '0'\)/);
  assert.match(tokens, /if \(\$tailWalkForceOn\) \{ 6 \} else \{ 20 \}/);
  assert.match(tokens, /if \(-not \$usedTailWalk\)/);
});
