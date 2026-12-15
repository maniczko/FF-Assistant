import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadCommandsFromFile, createCommandRegistry } from '../live/commands.mjs';
import { ManualHintService } from '../live/manual-hint-service.mjs';
import { TranscriptBuffer } from '../../modules/live-copilot/src/transcript-buffer.js';

const cmd = window => ({ Id: 'custom-window', Name: 'Test', Prompt: 'Test', Enabled: true, ...(window === undefined ? {} : { WindowSeconds: window }) });
test('window settings reload from legacy JSON without changing old defaults', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ff-window-'));
  try {
    const file = join(dir, 'commands.json');
    for (const window of [30, 60, 120]) {
      writeFileSync(file, JSON.stringify([cmd(window)]));
      assert.equal(loadCommandsFromFile(file)['custom-window'].windowSeconds, window);
    }
    assert.equal(createCommandRegistry([cmd()])['custom-window'].windowSeconds, undefined);
    assert.equal(createCommandRegistry([cmd('120')])['custom-window'].windowSeconds, undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('command selects the requested bounded realtime context', async () => {
  const buffer = new TranscriptBuffer({ meetingId:'m' });
  for (const [id,start,end] of [['old',0,1],['recent',40,41],['new',69,70]]) {
    buffer.ingest({ transcript_id:'m', chunk_id:id, text:id, start_time:start, end_time:end });
  }
  let context;
  const service = new ManualHintService({ session: { safeSnapshot: o => ({ ok:true, snapshot:buffer.snapshot(o) }) },
    enabled:true, commandRegistry:createCommandRegistry([cmd(30)]), generate:async req => { context=req.context; return 'ok'; } });
  assert.equal((await service.request({ commandId:'custom-window' })).ok, true);
  assert.match(context, /recent/); assert.match(context, /new/); assert.doesNotMatch(context, /old/);
});

test('Windows command save and reload preserves valid settings and rejects invalid settings', () => {
  if (process.platform !== 'win32') return;
  const dir = mkdtempSync(join(tmpdir(), 'ff-window-ps-'));
  try {
    const script = join(dir, 'test.ps1');
    const source = resolve('apps/desktop-windows-test/Commands.ps1').replaceAll("'", "''");
    const target = join(dir, 'commands.json').replaceAll("'", "''");
    writeFileSync(script, `\uFEFF$ErrorActionPreference='Stop'\n. '${source}'\n$c = [pscustomobject]@{Id='test'; Name='test'; Prompt='test'; Shortcut=''; Enabled=$true; WindowSeconds=120}\nExport-FirefliesCommands -Path '${target}' -Commands @($c)\n$r = @(Read-FirefliesCommands -Path '${target}')\nif ($r[0].WindowSeconds -ne 120) { throw 'window lost' }\n$c.WindowSeconds = 600\ntry { [void](Assert-FirefliesCommands @($c)); throw 'invalid accepted' } catch { if ($_.Exception.Message -eq 'invalid accepted') { throw } }\n`);
    execFileSync('powershell.exe', ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script], { stdio:'pipe' });
  } finally { rmSync(dir, { recursive:true, force:true }); }
});
