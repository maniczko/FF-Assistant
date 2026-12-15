import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';

test('export rejects a recognisable credential in prompt without overwriting destination or echoing it', { skip: process.platform !== 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'ff-export-'));
  try {
    const modulePath = resolve('apps/desktop-windows-test/Commands.ps1').replaceAll("'", "''");
    const destination = join(dir, 'commands.json').replaceAll("'", "''");
    const synthetic = [['sk','proj','Z'.repeat(32)].join('-'), ['ghp','Z'.repeat(32)].join('_'), 'AKIA' + 'Z'.repeat(16)];
    const keys = synthetic.map(s => `'${s}'`).join(',');
    const ps = `$ErrorActionPreference='Stop'; . '${modulePath}'; [IO.File]::WriteAllText('${destination}','UNCHANGED'); foreach ($key in @(${keys})) { foreach ($field in @('Prompt','Name','Role','Id','Model')) { $c=[pscustomobject]@{Id='test';Name='test';Prompt='test';Role='auto';Model='';Shortcut='';Enabled=$true}; $c.$field=$key; try { Export-FirefliesCommands -Path '${destination}' -Commands @($c); throw 'not blocked' } catch { if ($_.Exception.Message -notlike 'Export blocked:*') { throw }; if ($_.Exception.Message.Contains($key)) { throw 'secret echoed' } } } }; exit 0`;
    const encoded = Buffer.from(ps, 'utf16le').toString('base64');
    execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',encoded],{stdio:'pipe'});
    assert.equal(readFileSync(join(dir,'commands.json'),'utf8'), 'UNCHANGED');
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('normal prompt remains exportable; extra transcript and key fields are omitted', { skip: process.platform !== 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'ff-export-'));
  try {
    const modulePath = resolve('apps/desktop-windows-test/Commands.ps1').replaceAll("'", "''");
    const destination = join(dir, 'commands.json').replaceAll("'", "''");
    const ps = `$ErrorActionPreference='Stop'; . '${modulePath}'; $c=[pscustomobject]@{Id='test';Name='test';Prompt='Summarize in bullets';Shortcut='';Enabled=$true;Transcript='EXTRA_PRIVATE';ApiKey='EXTRA_KEY'}; Export-FirefliesCommands -Path '${destination}' -Commands @($c)`;
    const encoded = Buffer.from(ps, 'utf16le').toString('base64');
    execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',encoded],{stdio:'pipe'});
    const data = readFileSync(join(dir,'commands.json'),'utf8');
    assert.match(data,/Summarize in bullets/); assert.doesNotMatch(data,/EXTRA_PRIVATE|EXTRA_KEY/);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('malformed, invalid and duplicate imports do not replace the target library', { skip: process.platform !== 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'ff-import-'));
  try {
    const modulePath = resolve('apps/desktop-windows-test/Commands.ps1').replaceAll("'", "''");
    const sourcePath = join(dir, 'source.json'); const targetPath = join(dir, 'target.json');
    const source = sourcePath.replaceAll("'", "''"); const target = targetPath.replaceAll("'", "''");
    const item = { Id:'duplicate', Name:'Name', Prompt:'Instruction', Shortcut:'', Enabled:true };
    for (const invalid of ['{', JSON.stringify([{...item, Id:'invalid id!'}]), JSON.stringify([item,item])]) {
      writeFileSync(sourcePath, invalid); writeFileSync(targetPath, 'ORIGINAL');
      const ps = `$ErrorActionPreference='Stop'; . '${modulePath}'; try { Import-FirefliesCommands -SourcePath '${source}' -TargetPath '${target}' | Out-Null; exit 2 } catch { exit 0 }`;
      const encoded = Buffer.from(ps,'utf16le').toString('base64');
      execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',encoded],{stdio:'pipe'});
      assert.equal(readFileSync(targetPath,'utf8'),'ORIGINAL');
    }
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
