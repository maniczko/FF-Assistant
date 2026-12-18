import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('new profile defaults contain writable UseNotion and can be toggled', { skip: process.platform !== 'win32' }, () => {
  const modulePath = resolve('apps/desktop-windows-test/Commands.ps1').replaceAll("'", "''");
  const absentPath = join(tmpdir(), `ff-no-config-${randomUUID()}.json`).replaceAll("'", "''");
  const script = `$ErrorActionPreference='Stop'; . '${modulePath}'; $list=@(Read-FirefliesCommands '${absentPath}'); $c=$list | Where-Object { $_.Id -eq 'answer-short' } | Select-Object -First 1; if ($null -eq $c.PSObject.Properties['UseNotion']) { throw 'property missing' }; $c.UseNotion=$true; if ($c.UseNotion -ne $true) { throw 'toggle failed' }`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  assert.doesNotThrow(() => execFileSync('powershell.exe', ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',encoded], {stdio:'pipe'}));
});
