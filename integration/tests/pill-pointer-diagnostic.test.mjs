// Static checks: no PowerShell or Fireflies runtime is required here.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read = rel => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const script = read('scripts/Measure-FirefliesPointerRecovery.ps1');
const launcher = read('RUN-PILL-POINTER-DIAG.cmd');
const section = (start, end) => script.slice(script.indexOf(start), script.indexOf(end));

const anchor = section('function Get-FfPointerAnchor', 'function Get-FfPointerSample');
const sample = section('function Get-FfPointerSample', 'function Measure-FfPointerPhase');
const measure = section('function Measure-FfPointerPhase', 'function Read-FfPillLook');
const decision = section('function Get-FfPointerDecision', 'function Save-FfPointerReport');

test('launcher is ASCII/CRLF and invokes only the local script under normal PowerShell policy', () => {
  assert.doesNotMatch(script, /[^\x00-\x7F]/);
  assert.match(script, /^#requires -Version 5\.1/);
  assert.doesNotMatch(launcher, /[^\x00-\x7F]|(?<!\r)\n|\r(?!\n)|ExecutionPolicy|Unblock-File/i);
  assert.match(launcher, /powershell\.exe -NoLogo -NoProfile -STA -File "%~dp0scripts\\Measure-FirefliesPointerRecovery\.ps1"\r\nset "RUN_RC=%ERRORLEVEL%"/);
  assert.match(launcher, /pause\r\nexit \/b %RUN_RC%\r\n$/);
});

test('only passive native/UIA queries are used, with no image, transcript, clipboard or input path', () => {
  assert.deepEqual([...script.matchAll(/extern \w+ (\w+)\(/g)].map(m => m[1]),
    ['GetCursorPos', 'WindowFromPoint', 'IsChild', 'GetClassName']);
  assert.deepEqual([...script.matchAll(/\[FfPaintWin32\]::(\w+)/g)].map(m => m[1]),
    ['IsWindow', 'IsWindow', 'GetWindowRect']);
  assert.deepEqual([...script.matchAll(/\. \(Join-Path \$PSScriptRoot '([^']+)'\)/g)].map(m => m[1]),
    ['FirefliesUiaCommon.ps1', 'FirefliesVisual.ps1']);
  assert.doesNotMatch(script, /PostMessage|SendMessage|SendInput|mouse_event|keybd_event|SendKeys|SetCursorPos|SetForegroundWindow|SetFocus|SetWindowsHook|Clipboard|GetText\(|DocumentRange|Get-FfTranscript|\.Toggle\(|\.Invoke\(|\.Select\(|Restore-FfState|Invoke-FfRepaintNudge|Get-FfPillSignature|Compare-FfPillSignature|BitBlt|CopyFromScreen|GetWindowText|Invoke-WebRequest|Invoke-RestMethod|ExecutionPolicy/i);
});

test('a test recording and collapsed target are checked at both ends, without polling UIA', () => {
  assert.match(anchor, /Get-FfLiveAssistWindows[\s\S]+\$windows\.Count -ne 1/);
  assert.match(anchor, /Find-FfNamed \$window 'Stop recording'[\s\S]+\$stop\.Count -ne 1 -or !\$stop\[0\]\.Current\.IsEnabled/);
  assert.match(anchor, /@\('Transcript', 'Search', 'Copy'\)[\s\S]+IsOffscreen[\s\S]+Find-FfNamed \$window 'Notes'/);
  assert.equal([...script.matchAll(/= Get-FfPointerAnchor\b/g)].length, 2);
  assert.match(script, /Read-Host 'Czy trwa jedno TESTOWE nagranie[\s\S]+\$before = Get-FfPointerAnchor[\s\S]+if \(\$before\.code -eq 'collapsed'\)[\s\S]+Measure-FfPointerPhase \$phase \$before\.hwnd \$session[\s\S]+\$after = Get-FfPointerAnchor/);
  assert.match(script, /\$after\.hwnd -eq \$before\.hwnd -and \(Test-FfSameTarget \$before\.target \$after\.target\)/);
  assert.match(script, /Get-FfUnderlayCount \$before\.ids[\s\S]+Get-FfUnderlayCount \$after\.ids/);
  assert.doesNotMatch(sample + measure, /Read-Host|Get-FfPointerAnchor|Get-FfLiveAssistWindows|Find-FfNamed|Get-FfUnderlayCount/);
  assert.ok(script.lastIndexOf('Read-FfPillLook') > script.lastIndexOf('$after = Get-FfPointerAnchor'));
});

test('phase qualification distinguishes no movement, outside movement and sampled native entry and exit', () => {
  assert.deepEqual([...script.matchAll(/key = '(\w+)'; ms = (\d+);/g)].map(m => [m[1], Number(m[2])]),
    [['idle', 5000], ['move_outside', 6000], ['enter_leave', 8000]]);
  assert.match(sample, /WindowFromPoint\(\$p\)[\s\S]+\$hit -eq \$Hwnd -or \[FfPointerDiagWin32\]::IsChild\(\$Hwnd, \$hit\) -or \[FfPointerDiagWin32\]::IsChild\(\$hit, \$Hwnd\)/);
  assert.match(sample, /'FirefliesDockGlassUnderlay'\) \{ 'underlay' \}\s+elseif \(\$inRect\) \{ 'rect_only' \} else \{ 'outside' \}/);
  assert.match(measure, /\$sample\.point\.X -ne \$lastPoint\.X -or \$sample\.point\.Y -ne \$lastPoint\.Y/);
  assert.match(measure, /\$m\.maxGapMs -le 250 -and !\$m\.unknownSamples -and !\$m\.boundaryMoved/);
  assert.match(measure, /'idle' \{ \$m\.qualified = \(!\$m\.moved -and \$m\.outsideSamples -eq \$m\.samples\)/);
  assert.match(measure, /'move_outside' \{ \$m\.qualified = \(\$m\.moved -and \$m\.outsideSamples -eq \$m\.samples\)/);
  assert.match(measure, /'enter_leave' \{ \$m\.qualified = \(\$m\.moved -and \$m\.firstOutside -and \$m\.targetHitSamples -gt 0 -and \$m\.lastOutside\)/);
});

test('decision needs the same target and earlier qualified phases before crediting recovery', () => {
  assert.match(decision, /postflight -ne 'collapsed_same'[\s\S]+normal_at_start[\s\S]+\$looks\.before -ne 'grey'/);
  assert.match(decision, /\$phases\.idle\.qualified[\s\S]+recovered_idle[\s\S]+\$looks\.idle -ne 'grey'[\s\S]+\$phases\.move_outside\.qualified[\s\S]+recovered_outside[\s\S]+\$looks\.move_outside -ne 'grey'[\s\S]+\$phases\.enter_leave\.qualified[\s\S]+recovered_enter_leave[\s\S]+grey_throughout/);
});

test('only aggregate results and fixed codes reach a unique, create-only report', () => {
  const save = section('function Save-FfPointerReport', "Write-Host 'FF-011:");
  assert.match(save, /'pill-pointer-diag-' \+ \[Guid\]::NewGuid\(\)\.ToString\('N'\) \+ '\.json'/);
  assert.match(save, /\$Report \| ConvertTo-Json -Depth 6/);
  assert.match(save, /\[IO\.File\]::Open\(\$path, \[IO\.FileMode\]::CreateNew\)/);
  assert.equal([...script.matchAll(/\bConvertTo-Json\b/g)].length, 1);
  assert.match(script, /Save-FfPointerReport \$report/);
  assert.doesNotMatch(script, /\$report(?:\.\w+|\[[^\r\n\]]+\])+ *= *(?:\[[\w.]+\])?\$(?:sample|session|before(?!\.code\b)|after(?!\.code\b)|hwnd|point|hit|class|_\b)/i);
  assert.match(script, /\$report\.phases\[\$phase\.key\] = Measure-FfPointerPhase /);
  assert.doesNotMatch(measure, /\$m\.\w+ = \$(?:sample|Session\.last|lastPoint|Hwnd)\b/i);
  assert.doesNotMatch(script, /\b(?:Remove-Item|Set-Content|Add-Content|Out-File|Export-Clixml|WriteAllText|CreateText)\b/);
});
