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
  // 25.11.2026: the old failure line blamed the PowerShell policy although the script had run and
  // stopped at its own start check. The message must point at the Start line instead.
  assert.doesNotMatch(launcher, /polityka/i);
  assert.match(launcher, /if not "%RUN_RC%"=="0" echo [^\r\n()]*linii Start[^\r\n()]*\r\n/);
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
  assert.match(anchor, /Find-FfNamed \$window 'Stop recording'[\s\S]+\$stop\.Count -ne 1 -or \$uia\.stopEnabled -ne 1\) \{ \$anchor\.reason = 'recording_unconfirmed'/);
  assert.match(anchor, /\$notes\.Count -ne 1\) \{ \$anchor\.reason = 'collapse_unconfirmed'[\s\S]+\$anchor\.code = 'collapsed'/);
  assert.match(anchor, /@\('Transcript', 'Search', 'Copy'\)[\s\S]+IsOffscreen[\s\S]+Find-FfNamed \$window 'Notes'/);
  assert.equal([...script.matchAll(/= Get-FfPointerAnchor\b/g)].length, 2);
  assert.match(script, /Read-Host 'Czy trwa jedno TESTOWE nagranie[\s\S]+\$before = Get-FfPointerAnchor[\s\S]+if \(\$before\.code -in @\('collapsed', 'window_only'\)\)[\s\S]+Measure-FfPointerPhase \$phase \$before\.hwnd \$session[\s\S]+\$after = Get-FfPointerAnchor/);
  assert.match(script, /\$after\.hwnd -eq \$before\.hwnd -and \[string\]\$after\.windowId -eq \[string\]\$before\.windowId/);
  assert.match(script, /\$before\.code -eq 'collapsed' -and \$after\.code -eq 'collapsed' -and\s+\(Test-FfSameTarget \$before\.target \$after\.target\)\) \{ 'collapsed_same' \} else \{ 'same_window' \}/);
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
  assert.match(decision, /postflight -notin @\('collapsed_same', 'same_window'\)[\s\S]+normal_at_start[\s\S]+\$looks\.before -ne 'grey'/);
  assert.match(decision, /\$looks\.initial -eq 'grey' -and \$looks\.before -eq 'normal'\) \{ return 'recovered_before_phases' \}[\s\S]+normal_at_start/);
  assert.match(decision, /\$phases\.idle\.qualified[\s\S]+recovered_idle[\s\S]+\$looks\.idle -ne 'grey'[\s\S]+\$phases\.move_outside\.qualified[\s\S]+recovered_outside[\s\S]+\$looks\.move_outside -ne 'grey'[\s\S]+\$phases\.enter_leave\.qualified[\s\S]+recovered_enter_leave[\s\S]+grey_throughout/);
});

test('only aggregate results and fixed codes reach a unique, create-only report', () => {
  const save = section('function Save-FfPointerReport', "Write-Host 'FF-011:");
  assert.match(save, /'pill-pointer-diag-' \+ \[Guid\]::NewGuid\(\)\.ToString\('N'\) \+ '\.json'/);
  assert.match(save, /\$Report \| ConvertTo-Json -Depth 6/);
  assert.match(save, /\[IO\.File\]::Open\(\$path, \[IO\.FileMode\]::CreateNew\)/);
  assert.equal([...script.matchAll(/\bConvertTo-Json\b/g)].length, 1);
  assert.match(script, /Save-FfPointerReport \$report/);
  assert.doesNotMatch(script, /\$report(?:\.\w+|\[[^\r\n\]]+\])+ *= *(?:\[[\w.]+\])?\$(?:sample|session|before(?!\.(?:code|reason|uia)\b)|after(?!\.(?:code|reason|uia)\b)|hwnd|point|hit|class|_\b)/i);
  assert.match(script, /\$report\.phases\[\$phase\.key\] = Measure-FfPointerPhase /);
  assert.doesNotMatch(measure, /\$m\.\w+ = \$(?:sample|Session\.last|lastPoint|Hwnd)\b/i);
  assert.doesNotMatch(script, /\b(?:Remove-Item|Set-Content|Add-Content|Out-File|Export-Clixml|WriteAllText|CreateText)\b/);
});

test('start check records what UIA sees as counts and flags only, and still runs the passive phases', () => {
  // 25.11.2026 (p0.10, Windows): Start: recording_unconfirmed with the pill grey, so no phase ran.
  const uia = anchor.slice(anchor.indexOf('$uia = [ordered]@{'), anchor.indexOf('if ($panelVisible)'));
  const fields = [...uia.matchAll(/^\s+(\w+) = (.+)$/gm)].map(m => [m[1], m[2]]);
  assert.deepEqual(fields.map(f => f[0]), ['stop', 'stopEnabled', 'stopOffscreen', 'notes', 'panelVisible', 'nodes']);
  for (const [, value] of fields) assert.match(value, /^(?:\[int\]|\$\(if \(\$stop\.Count -eq 1\) \{ \[int\]\[bool\])/);
  assert.doesNotMatch(uia, /\.Name\b|Get-FfRuntimeId|ClassName|BoundingRectangle/);
  // A visibly open panel still stops the run; missing recording controls do not.
  assert.match(anchor, /if \(\$panelVisible\) \{ return @\{ code = 'not_collapsed'; uia = \$uia \} \}/);
  assert.ok(anchor.indexOf("code = 'not_collapsed'") < anchor.indexOf("code = 'window_only'"));
  assert.ok(anchor.indexOf('IsWindow($hwnd)') < anchor.indexOf("'Stop recording'"), 'the window handle is confirmed before any control');
  assert.match(script, /\$report\.uiaBefore = \$before\.uia[\s\S]+\$report\.uiaAfter = \$after\.uia/);
  assert.match(script, /schema = 2;/);
});

test('the first appearance rating comes before any UI Automation call of the script', () => {
  const first = script.indexOf("$report.looks['initial'] = Read-FfPillLook");
  assert.ok(first > 0);
  assert.ok(first < script.indexOf(". (Join-Path $PSScriptRoot 'FirefliesUiaCommon.ps1')"));
  assert.ok(first < script.indexOf('$before = Get-FfPointerAnchor'));
  assert.ok(first > script.indexOf("Read-Host 'Czy trwa jedno TESTOWE nagranie"));
});

test('a failed start check prints a plain hint and keeps a non-zero exit code', () => {
  const hint = section('function Get-FfPointerStartHint', "Write-Host 'FF-011:");
  for (const code of ['fireflies_not_running', 'live_assist_missing', 'multiple_live_assist', 'not_collapsed', 'target_unconfirmed']) {
    assert.match(hint, new RegExp(`'${code}' \\{ return '[^']+' \\}`));
  }
  assert.match(script, /\$startHint = Get-FfPointerStartHint \$before\.code/);
  assert.match(script, /\$rc = 1\r?\ntry \{/);
  assert.equal([...script.matchAll(/\$rc = 0/g)].length, 1);
});
