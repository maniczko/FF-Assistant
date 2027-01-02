// Static checks of the Windows capture worker. They do not execute PowerShell and are
// not evidence of behaviour on real Fireflies; the Windows CI job parses the scripts.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {WORKER_CODES} from '../capture/recoverable-reader.mjs';

const root = resolve(import.meta.dirname, '../..');
const read = rel => readFileSync(resolve(root, rel), 'utf8');
const worker = read('scripts/FirefliesCaptureWorker.ps1');
const common = read('scripts/FirefliesUiaCommon.ps1');
const restorer = read('scripts/Restore-FirefliesState.ps1');
const tokens = read('scripts/FirefliesTranscriptTokens.ps1');
const inspector = read('scripts/Inspect-FirefliesLayout.ps1');
const repaint = read('scripts/FirefliesRepaint.ps1');
const repaintTest = read('scripts/Test-FirefliesRepaint.ps1');
const visual = read('scripts/FirefliesVisual.ps1');
const trials = read('scripts/capture-trials.mjs');
const collect = read('ZBIERZ-WYNIKI-WINDOWS.cmd');
const ui = read('apps/desktop-windows-test/LiveManualUi.ps1');

test('new capture scripts are ASCII-only for Windows PowerShell 5.1', () => {
  for (const source of [worker, common, restorer, tokens, inspector]) assert.doesNotMatch(source, /[^\x00-\x7F]/);
});

test('no physical cursor movement, coordinate clicks, or global synthetic input are used', () => {
  for (const source of [worker, common, restorer, tokens, inspector]) {
    assert.doesNotMatch(source, /SetCursorPos|mouse_event|SendInput|keybd_event|SendKeys|BoundingRectangle|ClickablePoint|0x0201|0x0202/);
  }
  for (const source of [worker, restorer, tokens, inspector]) {
    assert.doesNotMatch(source, /['"]Minimize['"]/);
  }
  // FF-011 verified fix: Minimize is invoked strictly via UIA inside Invoke-FfDirectMinimizeCollapse,
  // called only from Restore-FfState when Before.panel is collapsed and state still matches Left.
  assert.match(common, /function Invoke-FfDirectMinimizeCollapse/);
  assert.match(common, /Invoke-FfElement \$minBtn/);
  assert.match(common, /WS_EX_TRANSPARENT|0x20L/);
  const restoreFn = common.slice(common.indexOf('function Restore-FfState'));
  assert.ok(restoreFn.indexOf('Invoke-FfDirectMinimizeCollapse') > restoreFn.indexOf("return 'user_changed'"));
});

test('every UI change waits for the host journal acknowledgement first', () => {
  const handshake = [...worker.matchAll(/Wait-FfHostReply \$op/g)].map(m => m.index);
  const toggle = worker.indexOf('$toggle.Toggle()');
  const tab = worker.indexOf('Invoke-FfElement $recheck.transcript');
  assert.ok(handshake.length >= 3);
  assert.ok(handshake[0] < toggle && toggle > 0, 'expand happens after the first acknowledgement');
  assert.ok(handshake[1] < tab && tab > toggle, 'tab switch happens after the second acknowledgement');
  assert.ok(worker.indexOf("action = 'expand'") < handshake[0]);
  assert.match(worker, /\$mutated = \$true\s+\$toggle\.Toggle\(\)/, 'mutation is flagged before the action');
});

test('worker restores in finally and only undoes its own changes', () => {
  const fin = worker.indexOf('} finally {\n        if ($mutated) {');
  assert.ok(fin > 0);
  assert.ok(worker.indexOf('Restore-FfState', fin) > fin);
  assert.match(common, /if \(Test-FfSameState \$now\.state \$Before\) \{ return 'not_needed' \}/);
  assert.match(common, /if \(-not \(Test-FfSameState \$now\.state \$Left\)\) \{ return 'user_changed' \}/);
  assert.match(restorer, /Restore-FfState -Target \$entry\.target -Before \$entry\.before -Left \$entry\.expect/);
});

test('worker never persists or prints transcript text outside the JSON frame', () => {
  for (const source of [worker, common, restorer, tokens]) {
    assert.doesNotMatch(source, /Out-File|Set-Content|Add-Content|WriteAllText|Export-Csv|Export-Clixml|Write-Host|Write-Output|Start-Transcript/);
  }
  assert.match(worker, /clipboard_rich_content/);
  assert.match(worker, /GetClipboardSequenceNumber\(\) -eq \$ours/, 'clipboard restored only if unchanged since our copy');
});

test('worker error codes are known to the host and translated in the UI', () => {
  const emitted = new Set([...worker.matchAll(/Stop-FfStep '([a-z_]+)'/g)].map(m => m[1]));
  for (const code of emitted) assert.ok(WORKER_CODES.has(code), code);
  for (const code of ['restore_unconfirmed', 'user_changed', 'panel_state_unknown', 'expand_failed',
    'tab_switch_failed', 'clipboard_rich_content', 'journal_unavailable']) {
    assert.match(ui, new RegExp(`\\b${code}='`), code);
  }
});

test('protocol event names match the host', () => {
  for (const ev of ['observed', 'intent', 'mutated', 'checkpoint', 'result', 'verified', 'opened', 'minimized']) assert.match(worker, new RegExp(`ev = '${ev}'`));
  assert.match(restorer, /ev = 'restore'/);
});

test('the 2.x token reader and the layout probe are read-only', () => {
  for (const source of [tokens, inspector]) {
    assert.doesNotMatch(source, /\.Invoke\(\)|\.Toggle\(\)|\.Select\(\)|SetFocus|Clipboard|SetForegroundWindow|ScrollIntoView|\.Scroll\(|SetValue/);
  }
  // Only allowlisted control names are printable; text nodes have kind and length only.
  assert.match(inspector, /\$Type -in \$interactive -and \$Name -in \$uiNames/);
  assert.match(inspector, /' text=' \+ \$kind \+ ' len=' \+ \$Name\.Length/);
  assert.doesNotMatch(inspector, /\$observation\.state\.tabName|' id=' \+ \$id/);
  assert.doesNotMatch(inspector, /GetText\(|DocumentRange|\.tokens \|[^\n]*Add-Line \$_/);
});

test('worker tries the clipboard-free 2.x reader before the opt-in clipboard fallback', () => {
  const v2 = worker.indexOf('Get-FfTranscriptTokens -Window $current.window');
  const clip = worker.indexOf('Read-FfClipboardTranscript -Copy $surface.copy');
  assert.ok(v2 > 0 && clip > v2);
  assert.match(worker, /\. \(Join-Path \$PSScriptRoot 'FirefliesTranscriptTokens\.ps1'\)/);
  assert.match(worker, /\$frame\.Remove\('tokens'\)/, 'no partial text is returned on failure');
});

test('FF-011 repaint nudges never move the cursor or send input to other windows, and are off by default', () => {
  for (const source of [repaint, repaintTest]) {
    assert.doesNotMatch(source, /[^\x00-\x7F]/);
    assert.doesNotMatch(source, /SetCursorPos|mouse_event|SendInput|keybd_event|SendKeys|SetForegroundWindow|ClickablePoint|Clipboard|GetText\(|DocumentRange|['"]Minimize['"]/);
  }
  // Only mouse-move (0x0200) and mouse-leave (0x02A3) are posted, and only to the Fireflies window handle.
  const posted = [...repaint.matchAll(/PostMessage\(\$h, (0x[0-9A-Fa-f]+)/g)].map(m => m[1].toLowerCase());
  assert.deepEqual([...new Set(posted)].sort(), ['0x0200', '0x02a3']);
  // Worker and restorer apply a nudge only when explicitly enabled and only after a confirmed collapse.
  assert.match(worker, /\$script:FfRepaint = \[string\]\$env:FF_CAPTURE_REPAINT/);
  assert.match(worker, /if \(\$script:FfRepaint -and \$restore -eq 'restored' -and \[string\]\$before\.panel -eq 'collapsed'\)/);
  assert.match(restorer, /if \(\$repaint -and \$panel -eq 'restored' -and \[string\]\$entry\.before\.panel -eq 'collapsed'\)/);
  assert.match(repaint, /if \(\$Mode -notin \$script:FfRepaintModes\) \{ return 'off' \}/);
});

test('a missing recording is reported with a reason code, never a window title', () => {
  assert.match(common, /code = 'no_active_recording'; detail = \(Get-FfNoWindowDetail \$ProcessIds\)/);
  assert.match(common, /code = 'no_active_recording'; detail = 'no_stop_button'/);
  // The reason is a fixed code: Get-FfNoWindowDetail never returns a window Name.
  const fn = common.slice(common.indexOf('function Get-FfNoWindowDetail'), common.indexOf('# Observe the Live Assist window'));
  assert.doesNotMatch(fn, /return[^\n]*Current\.Name/);
  assert.match(worker, /if \(\$observed\.detail\) \{ \$diag = 'obs:' \+ \[string\]\$observed\.detail \}/);
  // The probe prints only known app titles; any other title is replaced by its length.
  assert.match(inspector, /\$tn -in @\('Live Assist', 'Fireflies', 'Fireflies\.ai', ''\)/);
  assert.match(inspector, /'\(len=' \+ \$tn\.Length \+ '\)'/);
  // The experiment lets the operator fix Fireflies and retry instead of skipping every variant.
  assert.match(repaintTest, /\$attempt -ge 3/);
  assert.match(repaintTest, /Get-FfStartHint \$r/);
});

test('FF-011 picture check keeps pixels in memory, reports numbers only and runs only while collapsed', () => {
  assert.doesNotMatch(visual, /[^\x00-\x7F]/);
  // No image is saved, encoded, logged or printed, and no input or clipboard use.
  assert.doesNotMatch(visual, /\.Save\(|WriteAllBytes|WriteAllText|Out-File|Set-Content|Add-Content|Export-|ToBase64String|Write-Host|Write-Output|MemoryStream/);
  assert.doesNotMatch(visual, /SetCursorPos|mouse_event|SendInput|keybd_event|SendKeys|SetForegroundWindow|PostMessage|Clipboard|GetText\(|DocumentRange|ClickablePoint/);
  // The comparison returns a fixed-format summary string only.
  assert.match(visual, /return \('vis:d=' \+/);
  // Worker: off unless FF_CAPTURE_VISUAL=1, baseline only when collapsed, after-picture only when restored to collapsed.
  assert.match(worker, /\$script:FfVisual = \(\[string\]\$env:FF_CAPTURE_VISUAL -eq '1'\)/);
  assert.match(worker, /if \(\$script:FfVisual -and \[string\]\$before\.panel -eq 'collapsed'\) \{/);
  assert.ok(worker.indexOf('Get-FfPillSignature -Window $observed.window') < worker.indexOf("action = 'expand'"),
    'baseline picture is taken before the panel is opened');
  assert.match(worker, /if \(\$script:FfVisual -and \$null -ne \$visualBase -and \$restore -eq 'restored' -and \[string\]\$before\.panel -eq 'collapsed'\)/);
  assert.match(worker, /if \(\$seen\.ok -and \[string\]\$seen\.state\.panel -eq 'collapsed'\)/);
  // The signature itself never enters a frame sent to the host.
  for (const m of worker.matchAll(/Send-FfFrame[^\n]*/g)) assert.doesNotMatch(m[0], /visual|Signature/i);
  assert.doesNotMatch(worker, /\$frame\.[A-Za-z]+ = \$visual/);
  // Trials switch it on (numbers only), --no-visual switches it off.
  assert.match(trials, /if \(visual\) env\.FF_CAPTURE_VISUAL = '1'; else delete env\.FF_CAPTURE_VISUAL;/);
});

test('the one-step Windows runner writes no transcript text to its report', () => {
  assert.doesNotMatch(collect, /[^\x00-\x7F]/);
  assert.match(collect, /\r\n/);
  // The console-only tail (--show-tail) is never redirected into the report file.
  const trialsLine = collect.split(/\r\n/).find(l => l.includes('capture-trials.mjs'));
  assert.ok(trialsLine);
  assert.doesNotMatch(trialsLine, />>?\s*"?%REPORT%/);
  assert.match(collect, /parse-powershell\.ps1" >> "%REPORT%" 2>&1/);
});

test('Windows launchers keep local PowerShell policy and preserve the original failure past pause', () => {
  const repaintLaunch = read('TEST-ODMRAZANIE-PASTYLKI.cmd');
  for (const source of [collect, repaintLaunch]) {
    assert.doesNotMatch(source, /[^\x00-\x7F]|(?<!\r)\n|\r(?!\n)|ExecutionPolicy|Unblock-File/i);
    assert.match(source, /powershell\.exe[^\r\n]*\r\nset "RUN_RC=%ERRORLEVEL%"/);
    assert.match(source, /pause\r\nexit \/b %RUN_RC%/);
  }
  assert.match(collect, /capture-trials-short-%RANDOM%-%RANDOM%\.json/);
  assert.doesNotMatch(collect, /\bdel\b|capture-trials\.json/);
  assert.match(collect, /capture-trials\.mjs[^\r\n]*\r\nset "RUN_RC=%ERRORLEVEL%"/);
  assert.match(repaintLaunch, /pill-repaint-launch-failed\.txt/);
});

test('FF-011 picture copy uses Win32 BitBlt, not CopyFromScreen with combined flags (fails on .NET Framework)', () => {
  // 24.11.2026, Windows PowerShell 5.1: every picture failed with vis:base_capture_failed because
  // Graphics.CopyFromScreen rejects SourceCopy | CaptureBlt with InvalidEnumArgumentException.
  assert.doesNotMatch(visual, /\.CopyFromScreen\(/);
  assert.match(visual, /BitBlt\(dst, 0, 0, w, h, src, x, y, 0x40CC0020\)/);
  assert.match(visual, /\$hdc = \$g\.GetHdc\(\)/);
  assert.match(visual, /finally \{ \$g\.ReleaseHdc\(\$hdc\) \}/);
  // A failure names the exception type only (letters and digits), never a message.
  assert.match(visual, /code = \('capture_failed_' \+ \$kind\)/);
  assert.match(visual, /-replace '\[\^A-Za-z0-9\]', ''/);
  // Backdrop window count: class name comparison only, numbers out.
  assert.match(visual, /CountVisible\(\[int\[\]\]\$ProcessIds, 'FirefliesDockGlassUnderlay'\)/);
  assert.doesNotMatch(visual, /GetWindowText/);
});

test('FF-011 / FF-159 minimum open time: wait happens before the restore checks and is bounded', () => {
  assert.match(worker, /\$script:FfMinOpenMs = 300/);
  assert.match(restorer, /\$minOpen = 300/);
  assert.match(worker, /\$env:FF_CAPTURE_MIN_OPEN_MS -match '\^\\d\{1,5\}\$'/);
  assert.match(worker, /\$toggle\.Toggle\(\)\s+\$expandedAt = \[DateTime\]::UtcNow/);
  assert.match(worker, /\$settleMs = \[int\]\[Math\]::Max\(0, \[Math\]::Min\(2000, \$script:FfMinOpenMs - \$openMs\)\)/);
  assert.match(worker, /Restore-FfState -Target \$target -Before \$before -Left \$left -TimeoutMs \(\[int\]\$restoreMs\) -SettleMs \$settleMs/);
  assert.match(worker, /'open=' \+ \(\$openMs \+ \$settleMs\)/);
  // Restore-FfState waits first, then checks the state, so a user change during the wait is kept.
  const fn = common.slice(common.indexOf('function Restore-FfState'));
  const wait = fn.indexOf('Start-Sleep -Milliseconds ([Math]::Min(3000, $SettleMs))');
  assert.ok(wait > 0);
  assert.ok(wait < fn.indexOf('Get-FfObservation'));
  assert.ok(wait < fn.indexOf("return 'user_changed'"));
  assert.match(fn, /if \(\$SettleMs -gt 0 -and \[string\]\$Before\.panel -eq 'collapsed'\)/);
  // The separate restore process counts from the journal's createdAt, at most 2 s.
  assert.match(restorer, /\$entry\.createdAt/);
  assert.match(restorer, /\$settle = \[int\]\[Math\]::Max\(0, \[Math\]::Min\(2000, \$minOpen - \$age\)\)/);
  assert.match(restorer, /-TimeoutMs 4000 -SettleMs \$settle/);
  // Trials can override it for the hypothesis test.
  assert.match(trials, /if \(minOpenMs !== null\) env\.FF_CAPTURE_MIN_OPEN_MS = String\(minOpenMs\); else delete env\.FF_CAPTURE_MIN_OPEN_MS;/);
});

test('FF-011 experiment alternates the capture read and an equally long open by default and reports them', () => {
  assert.match(repaintTest, /\$Modes = @\('walk', 'long', 'walk', 'long', 'walk', 'long'\)/);
  assert.match(repaintTest, /ValidateSet\('none','long','walk',/);
  assert.match(repaintTest, /\$dwellMs = \$\(if \(\$Mode -in @\('long', 'walk'\)\) \{ 2500 \} else \{ 500 \}\)/);
  assert.match(repaintTest, /elseif \(\$Mode -notin @\('none', 'long', 'walk'\)\)/);
  assert.match(repaintTest, /' open=' \+ \$r\.open/);
  assert.match(repaintTest, /' ul=' \+ \$r\.ul/);
  const cycle = repaintTest.slice(repaintTest.indexOf('function Invoke-FfCycle'), repaintTest.indexOf('function Get-FfStartHint'));
  assert.match(cycle, /Wait-FfPanelState -Target \$start\.target -Panel 'expanded' -Tab 'transcript'/);
  assert.match(cycle, /Get-FfTranscriptSurface[\s\S]+\$r\.openVerified = \$true/);
  assert.match(cycle, /-Panel 'collapsed'[\s\S]+\$r\.closeVerified = \$true[\s\S]+'cycle_verified'/);
  assert.match(repaintTest, /if \(\$r\.openVerified -and \$r\.closeVerified\) \{ \$verified\+\+ \}/);
  assert.doesNotMatch(collect, /--count 20|TEST-ODMRAZANIE-PASTYLKI/i);
});

test('FF-011 walk variant reads like a capture but keeps only the reader code, then pads to the long open time', () => {
  const cycle = repaintTest.slice(repaintTest.indexOf('function Invoke-FfCycle'), repaintTest.indexOf('function Get-FfUiaSnapshot'));
  const walk = cycle.slice(cycle.indexOf("if ($Mode -eq 'walk')"), cycle.indexOf('Start-Sleep -Milliseconds $dwellMs'));
  assert.match(walk, /\$walkRead = Get-FfTranscriptTokens -Window \$open\.window -ExpectedRecordingId \(\[string\]\$start\.target\.recordingId\)/);
  assert.match(walk, /\$r\.walk = \[string\]\$walkRead\.diag\s+\$walkRead = \$null/);
  assert.match(walk, /\$dwellMs = \[int\]\[Math\]::Max\(\[long\]0, \[long\]\$dwellMs - \$walkClock\.ElapsedMilliseconds\)/);
  // Text pieces never leave the walk block: no tokens/rows anywhere else in the experiment.
  assert.doesNotMatch(repaintTest.replace(walk, ''), /\$walkRead|\.tokens\b|\.rows\b/);
  assert.doesNotMatch(walk, /\.tokens\b|Write-Host|\$lines/);
  // The read happens only after Transcript and the recording are confirmed, before the collapse.
  assert.ok(cycle.indexOf('$r.openVerified = $true') < cycle.indexOf("if ($Mode -eq 'walk')"));
  assert.ok(cycle.indexOf("if ($Mode -eq 'walk')") < cycle.indexOf('$collapseAttempted = $true'));
  assert.match(repaintTest, /' walk=' \+ \$r\.walk/);
});

test('FF-011 experiment rates first, then takes a count-only UIA snapshot and asks whether it changed a grey pill', () => {
  const snap = repaintTest.slice(repaintTest.indexOf('function Get-FfUiaSnapshot'), repaintTest.indexOf('function Get-FfStartHint'));
  assert.doesNotMatch(snap, /\.Name\b|Get-FfRuntimeId|ClassName|BoundingRectangle|Toggle\(\)|Invoke-FfElement|\.Invoke\(|\.Select\(|Get-FfTranscript/);
  assert.match(snap, /return \('uia:stop=' \+ \$stop\.Count \+ ',en=' \+ \$en \+ ',off=' \+ \$off \+ ',notes=' \+ \$notes\.Count \+ ',nodes=' \+ \[int\]\$nodes\)/);
  const main = repaintTest.slice(repaintTest.indexOf("if ($r.result -eq 'cycle_verified') {"));
  assert.ok(main.indexOf("Read-Host 'Jak wyglada pastylka TERAZ?") < main.indexOf('$r.uia = Get-FfUiaSnapshot'));
  assert.ok(main.indexOf('$r.uia = Get-FfUiaSnapshot') < main.indexOf("$r.afterProbe = "));
  assert.match(main, /if \(\$r\.answer -in @\('n', 'p', 'i'\)\) \{/);
  // A grey answer no longer ends the comparison; only an unusable answer or an unverified cycle does.
  assert.doesNotMatch(repaintTest, /if \(\$r\.answer -ne 't'\) \{ \$quit = \$true \}/);
  assert.match(repaintTest, /if \(\$r\.answer -eq '\?'\) \{ \$quit = \$true \}/);
  assert.match(repaintTest, /' after_probe=' \+ \$r\.afterProbe/);
});

test('v2 reads first on the locked Transcript, falls back cleanly, and gates Copy behind v2:empty', () => {
  const gate = worker.slice(worker.indexOf('function Get-FfLockedTranscriptObservation'), worker.indexOf('function Get-FfFocusPid'));
  assert.match(gate, /Test-FfSameTarget \$now\.target \$Target/);
  assert.match(gate, /state\.panel -ne 'expanded'[\s\S]+state\.tab -ne 'transcript'/);
  assert.doesNotMatch(worker, /\[ref\]\$ObsCount\s*=\s*\$null/);
  const read = worker.slice(worker.indexOf("step = 'read'"), worker.indexOf('$frame.Remove'));
  assert.match(read, /Wait-FfHostReply \$op[\s\S]+Get-FfLockedTranscriptObservation -Target \$target(?:\s+-ObsCount \(\[ref\]\$obsCount\))?(?:\s+-ProcessIds \$ids)?\s+\$read = Get-FfTranscriptTokens -Window \$current\.window -ExpectedRecordingId \$target\.recordingId/);
  assert.match(read, /'source_unconfirmed', 'capture_unavailable'[\s\S]+Get-FirefliesTranscript/);
  assert.match(read, /\$v1Offscreen[\s\S]+\$v1Code = 'no_active_recording'/);
  assert.match(read, /\$v1Code -ne 'no_active_recording' -and\s+\(\[string\]\$read\.diag -like 'v2:empty,\*' -or \[string\]\$read\.diag -eq 'v2:too_long'\)/);
  assert.match(read, /\$read\.sourceId -ne \[string\]\$target\.recordingId/);
  assert.match(tokens, /\$sourceId -ne \$ExpectedRecordingId[\s\S]+\$after\.panel\.Equals\(\$panel\)/);
  assert.match(worker, /'expand:unconfirmed'; Stop-FfStep 'expand_failed'/);
  assert.match(worker, /'tab:unconfirmed,last=' \+ \$lastCheck; Stop-FfStep 'tab_switch_failed'/);
});

test('manual preflight uses recording and panel anchors, not either reader or clipboard', () => {
  const start = inspector.indexOf('if ($Preflight)');
  const probe = inspector.slice(start, inspector.indexOf('\n}\n', start));
  assert.match(probe, /Get-FfObservation[\s\S]+state\.panel -eq 'expanded' -and \$seen\.state\.tab -eq 'transcript'/);
  assert.match(probe, /Get-FfTranscriptSurface[\s\S]+Get-FfRuntimeId \$surface\.stop\) -ne \[string\]\$seen\.target\.recordingId/);
  assert.match(common, /\$stops\.Count -gt 1[\s\S]+!\$stops\[0\]\.Current\.IsEnabled/);
  assert.doesNotMatch(probe, /Get-FirefliesTranscript|Get-FfTranscriptTokens|Clipboard|OutFile|Invoke-FfElement/);
});

test('latency stage 1+2 invariants preserve safety while bounding UIA and prewarming TLS', () => {
  assert.match(common, /\[string\]\$WindowId = '', \[switch\]\$SkipTabName/);
  assert.match(common, /\$script:FfStopBtnCond[\s\S]+\$script:FfMinVisCond/);
  assert.match(common, /Get-FfObservation -ProcessIds \$ProcessIds -WindowId \(\[string\]\$Target\.windowId\) -SkipTabName/);
  assert.match(common, /function Find-FfSurfaceNamedFallback/);
  assert.match(common, /function Get-FfStopMissingProbe[\s\S]+sz=.*sr=/);
  assert.match(worker, /Invoke-FfHoverWake -ProcessIds \$ids/);
  assert.match(tokens, /\[int\]\$MaxTokens = 600, \[int\]\$MaxChars = 36000/);
  assert.match(tokens, /Get-FfTranscriptSurface -Window \$Window -ExpectedPanel \$panel/);
  assert.match(tokens, /-Buckets \$SurfaceBuckets/);
  assert.match(common, /\[switch\]\$SkipMissingProbe/);
  assert.match(common, /buckets = \$buckets/);
  assert.match(worker, /Get-FfLockedTranscriptObservation[\s\S]*?-SkipTabName -SkipMissingProbe/);
  assert.match(worker, /Get-FfTranscriptTokens -Window \$current\.window -ExpectedRecordingId \$target\.recordingId -MaxTokens \$reqMaxTokens -MaxChars \$reqMaxChars -SurfaceBuckets \$current\.buckets/);
  assert.match(worker, /\$script:FfLastVerifyWindowId/);
  const hintClient = readFileSync(new URL('../live/openai-hint-client.mjs', import.meta.url), 'utf8');
  const liveManual = readFileSync(new URL('../live-manual.mjs', import.meta.url), 'utf8');
  assert.match(hintClient, /Object\.values\(free\)/);
  assert.doesNotMatch(hintClient, /'api\.openai\.com:443::'/);
  assert.match(liveManual, /generate\.prewarm\(\);[\s\S]+clearInterval\(prewarmTimer\)/);
});


test('Fireflies 2.0.13 adapters support Fireflies.ai main embed, Copy transcript, Find in transcript and live_panel_closed safely', () => {
  assert.match(common, /NameProperty, 'Fireflies\.ai'/);
  assert.match(common, /NameProperty, 'Copy transcript'/);
  assert.match(common, /NameProperty, 'Find in transcript'/);
  assert.match(common, /NameProperty, 'Show meeting controls'/);
  assert.match(common, /return \('live_panel_closed,windows=' \+ \$all\.Count\)/);
  assert.match(tokens, /\$compactLiveView[\s\S]+Find in transcript/);
  const captureFn = worker.slice(worker.indexOf('function Invoke-FfCapture'), worker.indexOf('function Invoke-FfVerify'));
  assert.doesNotMatch(captureFn, /Invoke-FfOpenLiveSurface/);
  assert.doesNotMatch(restorer, /Invoke-FfOpenLiveSurface/);
  assert.match(ui, /obs:live_panel_closed/);
  assert.match(ui, /open_fireflies_live/);
});

test('Fireflies UIA discovery uses FindFirst fast-path and live-manual keeps desktopWorkQueue unblocked by notion-sync and memory-refresh', () => {
  const liveManual = readFileSync(new URL('../live-manual.mjs', import.meta.url), 'utf8');
  assert.match(common, /\$script:FfStopEnabledCond\b/);
  assert.match(common, /FindFirst\(\$script:FfScope::Descendants,\s*\$script:FfStopEnabledCond\)/);
  assert.match(common, /FindFirst\(\$script:FfScope::Descendants,\s*\$script:FfShowControlsBtnCond\)/);
  assert.match(common, /function Find-FfMainOpenLiveState\b/);
  assert.match(common, /'Take Notes'/);
  assert.match(common, /'View Notes'/);
  assert.match(common, /NameProperty, 'LIVE'/);
  assert.match(common, /\\d\{1,2\}:\\d\{2\}/);
  assert.match(common, /Find-FfMainOpenLiveState -Window \$w/);
  assert.match(liveManual, /enqueueNotionWork\(/);
  const mrPos = liveManual.indexOf("action === 'memory-refresh'");
  const qPos = liveManual.indexOf('await enqueueDesktopWork(');
  assert.ok(mrPos > 0 && qPos > mrPos, 'memory-refresh must dispatch before enqueueDesktopWork so abortSilentRefresh can interrupt it immediately');

  const openScript = read('scripts/Open-FirefliesLiveSurface.ps1');
  const readerJs = read('integration/capture/desktop-reader.mjs');
  const requestsJs = read('integration/capture/desktop-requests.mjs');
  assert.doesNotMatch(openScript, /[^\x00-\x7F]/);
  assert.match(openScript, /Invoke-FfOpenLiveSurface/);
  assert.match(readerJs, /Open-FirefliesLiveSurface\.ps1/);
  assert.match(readerJs, /function openLiveSurface\(/);
  assert.match(requestsJs, /!automatic[\s\S]{0,160}obs:live_panel_closed[\s\S]{0,160}openLiveSurface/);
  assert.match(ui, /\$msg\.type -eq 'desktop\.stage'/);
});

test('Fireflies collapsed Open Fireflies dock pill reports live_panel_closed passively and expands via Open Fireflies UIA button', () => {
  assert.match(common, /\$script:FfOpenFirefliesBtnCond\b[\s\S]{0,220}NameProperty,\s*'Open Fireflies'/);
  assert.match(common, /\$script:FfHideRecordingBtnCond\b[\s\S]{0,180}NameProperty,\s*'Hide\. Recording continues'/);
  assert.match(common, /function Test-FfDockedOpenFirefliesPill[\s\S]{0,360}FfOpenFirefliesBtnCond[\s\S]{0,220}FfHideRecordingBtnCond/);
  assert.match(common, /if \(Test-FfDockedOpenFirefliesPill -Window \$window\)[\s\S]{0,220}dock=open_fireflies[\s\S]{0,250}detail = 'live_panel_closed'/);
  assert.match(common, /function Invoke-FfOpenLiveSurface[\s\S]{0,900}Test-FfDockedOpenFirefliesPill -Window \$existing\[0\][\s\S]{0,320}\$script:FfOpenFirefliesBtnCond[\s\S]{0,320}\$openedFromDock = \$true/);
  assert.match(common, /if \(\$openedFromDock\)[\s\S]{0,360}FindFirst\(\$script:FfScope::Descendants,\s*\$script:FfAnyStopEnabledCond\)[\s\S]{0,300}code = 'open_failed'/);
  const captureFn2 = worker.slice(worker.indexOf('function Invoke-FfCapture'), worker.indexOf('function Invoke-FfVerify'));
  assert.doesNotMatch(captureFn2, /Invoke-FfOpenLiveSurface/);
  assert.doesNotMatch(restorer, /Invoke-FfOpenLiveSurface/);
  assert.match(worker, /'open_live'\s*\{\s*Invoke-FfOpenLive \$request\s*\}/);
  assert.match(worker, /'minimize_live'\s*\{\s*Invoke-FfMinimizeLive \$request\s*\}/);
  const readerJs2 = read('integration/capture/desktop-reader.mjs');
  assert.doesNotMatch(readerJs2, /startOpenDaemon|warmOpenChild/, 'Stage 3 consolidates open_live into the single warm STA capture worker');
  assert.match(readerJs2, /recoverable\.openLive/);
  assert.match(readerJs2, /recoverable\.minimizeLive/);
  assert.match(ui, /\^obs:live_panel_closed\(\?:\[,;\]\|\$\)/);
});

test('Fireflies 2.1.2 Recording control, collapsed sidebar recovery, lazy Win32 load, and capture diagnostics work without text leakage', () => {
  const readerJs = read('integration/capture/desktop-reader.mjs');
  const legacyReader = read('apps/desktop-windows-test/Get-FirefliesTranscript.ps1');
  assert.match(common, /function Initialize-FfCollapseWin32\b/);
  assert.match(common, /\$script:FfRecordingBtnCond\b[\s\S]{0,180}NameProperty,\s*'Recording'/);
  assert.match(common, /\$script:FfRecordingEnabledCond\b[\s\S]{0,220}NameProperty,\s*'Recording'/);
  assert.match(common, /\$script:FfAnyStopEnabledCond\b/);
  assert.match(common, /function Test-FfPausedRecording\b[\s\S]{0,320}FfResumeBtnCond[\s\S]{0,220}FfGenNotesBtnCond/);
  assert.match(common, /Hide transcript and AskFred/);
  assert.match(common, /function Get-FfDiagMeta\b/);
  assert.match(worker, /empty_copy_disabled/);
  assert.match(worker, /\$frame\.meta = \(Get-FfDiagMeta -ProcessIds \$ids\)/);
  assert.match(legacyReader, /Get-FfTranscriptAnchors \$_ 'Recording'/);
  assert.match(readerJs, /FF_CAPTURE_DIAG_LOG/);
  assert.match(readerJs, /MAX_DIAG_LOG_LINES/);
  assert.match(ui, /obs:recording_paused/);
  assert.match(ui, /empty_copy_disabled/);
  assert.match(common, /function Resolve-FfTabListScope\b/);
  assert.match(common, /\$scopedTabs = Resolve-FfTabListScope -Window \$window -TranscriptElement \$transcript\[0\]/);
  assert.match(common, /\$scopedTabs = Resolve-FfTabListScope -Window \$now\.window -TranscriptElement \$now\.transcript/);
  assert.match(tokens, /search = \$search\[0\]/);
  assert.match(tokens, /Get-FfAncestorChain \$surface\.search \$walker \$panel/);
  assert.match(tokens, /\$visScrollers = @\(\$scrollers \| Where-Object/);
  assert.match(common, /function Set-FfCachedScanRootFromElement\b/);
  assert.match(common, /\$script:FfScanRootCache\b/);
  assert.match(common, /function Wait-FfState[\s\S]{0,400}Get-FfObservation -ProcessIds \$ProcessIds -WindowId \$WindowId -SkipMissingProbe/);
  assert.match(tokens, /searchChain = \$searchChain/);
  assert.match(tokens, /\$sChain = \$surface\.searchChain/);
  assert.match(ui, /\$defaultFastMode = \(\$isDesktop -and \$DesktopMode -eq 'Live' -and -not \$technical\)/);
  assert.match(ui, /\$chkFastMode\.Checked = \$defaultFastMode/);
  assert.match(common, /\[switch\]\$AllowDockedV2/);
  assert.match(common, /Test-FfDockedOpenFirefliesPill -Window \$windows\[0\]/);
  const verifyBody = worker.slice(worker.indexOf('function Invoke-FfVerify {'),worker.indexOf('function Invoke-FfOpenLive {'));
  assert.match(verifyBody, /Test-FfActiveRecording .*?-AllowDockedV2:\$allowV2 -WindowId \$verifyWindow/);
});

test('Stage 1 capture latency optimizations preserve fail-closed safety and clean Win32 minimize', () => {
  const openScript = read('scripts/Open-FirefliesLiveSurface.ps1');
  assert.match(common, /ShowWindowAsync\(IntPtr h, int nCmdShow\)/);
  assert.doesNotMatch(openScript, /Type:\\FfCollapseWin32|FfMinWin32|Add-Type/);
  assert.match(openScript, /\[FfUiaCollapseWin32\]::SetWindowPos\(\$hwnd,\s*\[IntPtr\]::new\(1\)/);
  assert.match(tokens, /ControlType -eq \$statusCt/);
  assert.match(tokens, /screen-reader-announcer/);
  const obsFn = common.slice(common.indexOf('function Get-FfObservation'), common.indexOf('function Test-FfSameState'));
  assert.ok(
    obsFn.indexOf('Test-FfDockedOpenFirefliesPill -Window $window') < obsFn.indexOf('Find-FfSurfaceNamedFallback -Window $window'),
    'docked Open Fireflies fast-path must run before the 10-scan named fallback'
  );
  assert.match(worker, /\$script:FfRecentTranscriptObs/);
  assert.match(worker, /Start-Sleep -Milliseconds 10/);
  assert.doesNotMatch(worker, /RestoreFg\(\$foreground\)[\s\S]{0,80}Start-Sleep -Milliseconds 100/);
  assert.match(worker, /obs:live_panel_closed,dock=open_fireflies\*[\s\S]{0,80}Get-FfDiagMeta/);
});

test('Stage 2 prototypes (tail walk & bg z-order) stay safe and window probe leaks no text', () => {
  const openScript = read('scripts/Open-FirefliesLiveSurface.ps1');
  const probeScript = read('scripts/Test-FirefliesWindowStates.ps1');
  assert.match(tokens, /\$env:FF_CAPTURE_TAIL_WALK -eq '1'/);
  assert.match(tokens, /if \(-not \$usedTailWalk\)/);
  assert.match(openScript, /\$env:FF_CAPTURE_MINIMIZE_LEGACY -eq '1'/);
  assert.match(openScript, /-Background:\$useBg/);
  assert.match(common, /SetWindowPos\(IntPtr h, IntPtr hAfter/);
  assert.match(common, /\[switch\]\$Background/);
  assert.doesNotMatch(probeScript, /Write-Output[\s\S]{0,80}\.tokens\b|Write-Host/);
  assert.match(probeScript, /hypothesisC_scrollHierarchy/);
  assert.match(probeScript, /hypothesisA_windowStates/);
});

test('Non-blocking WPF boundary prompt & Fireflies 2.1.2 docked fast-path + open hydration invariants', () => {
  const wpf = read('apps/desktop-windows-test/WpfNotification.ps1');
  assert.match(wpf, /x:Name="BoundaryDecisionBar"/);
  assert.match(wpf, /\[scriptblock\]\$OnBoundaryDecision/);
  assert.match(wpf, /SetBoundaryPrompt = \$setBoundaryPromptImpl/);
  assert.match(ui, /-OnBoundaryDecision/);
  assert.match(ui, /& \$wpfNotice\.SetBoundaryPrompt/);
  const bIdx = ui.indexOf("elseif ($isDesktop -and $msg.type -eq 'desktop.boundary')");
  const nmIdx = ui.indexOf("elseif ($isDesktop -and $msg.type -eq 'desktop.newMeeting')", bIdx);
  assert.ok(bIdx > 0 && nmIdx > bIdx);
  const boundaryBlock = ui.slice(bIdx, nmIdx);
  assert.doesNotMatch(boundaryBlock, /MessageBox\]::Show/, 'desktop.boundary must use non-blocking WPF card instead of modal MessageBox');
  const getWins = common.slice(common.indexOf('function Get-FfLiveAssistWindows'), common.indexOf('function Find-FfMainOpenLiveState'));
  assert.match(getWins, /Test-FfDockedOpenFirefliesPill -Window \$laVisible\[0\]/);
  assert.match(common, /Find-FfSurfaceBucketed -Window \$lw[\s\S]{0,600}\$stableRid\b/);
});
