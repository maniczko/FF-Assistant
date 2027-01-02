import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
const root=resolve(import.meta.dirname,'../..');
const read=path=>readFileSync(resolve(root,path),'utf8');
const entry=read('apps/desktop-windows-test/FirefliesGPT.ps1');
const manual=read('apps/desktop-windows-test/LiveManualUi.ps1');
const legacy=read('legacy/v4-recovered-candidate/FirefliesGPT.ps1');
const launcher=read('scripts/Start-Windows-LiveManual.ps1');
const winCi=read('.github/workflows/ci.yml');

test('derived WinForms host has exactly one persistent manual UI integration',()=>{
  assert.equal((entry.match(/Register-FfLiveManualUi -Form \$form/g)??[]).length,1);
  assert.equal((entry.match(/LiveManualUi\.ps1/g)??[]).length,1);
  assert.doesNotMatch(legacy,/(?:Register-FfLiveManualUi|LiveManualUi\.ps1)/);
});
test('derived app retains single-instance protection and keeps legacy action buttons disabled',()=>{
  assert.match(entry,/Local\\FirefliesGPT-V4/);
  for(const name of ['capture','submit','copyAgain','settings','mode'])
    assert.match(entry,new RegExp(`\\$${name}\\.Enabled=\\$false`));
  assert.match(entry,/\$editor\.ReadOnly=\$true/);
});
test('safe startup defaults to local synthetic demo, real mode requires explicit flag',()=>{
  assert.match(entry,/param\(\[switch\]\$AllowLive,\[switch\]\$OpenAITest,[^\n]+\$DesktopMode=''\)/);
  assert.match(manual,/\$isLive = \[bool\]\$AllowLive/);
  assert.match(launcher,/if \(\$Live\) \{/);
  assert.match(launcher,/\$args \+= '-AllowLive'/);
  assert.match(manual,/--live --consent --send-to-openai/);
  assert.match(manual,/Show-FfWpfConfirmDialog/);
  assert.match(manual,/\[Windows\.Forms\.MessageBox\]::Show/);
  assert.match(manual,/\[Windows\.Forms\.DialogResult\]::Yes/);
});
test('manual UI requires all three external environment credentials in live mode',()=>{
  for (const name of ['FIREFLIES_API_KEY','FIREFLIES_TRANSCRIPT_ID','OPENAI_API_KEY']){
    assert.ok(manual.includes(name));assert.ok(launcher.includes(name));
  }
  // Only the user-selected latency export may write a file from this host.
  const withoutExportWrite = manual.replace(
    'System.IO.File.WriteAllText(path, json, new System.Text.UTF8Encoding(false))', '');
  assert.doesNotMatch(withoutExportWrite,/\b(Set-ItemProperty|WriteAllText|Out-File|Set-Content)\b/);
  assert.equal((manual.match(/\[FfLatencyExport\]::Save/g)??[]).length,1);
  assert.match(manual,/\$dialog\.ShowDialog\(\$Form\)[\s\S]*?ConvertTo-Json -InputObject \(\$LatencySamples\.ToArray\(\)\)[\s\S]*?\[FfLatencyExport\]::Save\(\$dialog\.FileName, \$json\)/);
  assert.match(manual,/\$psi\.EnvironmentVariables\.Remove\(\$name\)/);
});
test('ctrl-alt-7 registration uses native Windows RegisterHotKey and unregisters on stop',()=>{
  assert.match(manual,/RegisterHotKey\(hwnd, HOTKEY_ID, MOD_ALT \| MOD_CONTROL \| MOD_NOREPEAT, 0x37\)/);
  assert.match(manual,/UnregisterHotKey\(hwnd, HOTKEY_ID\)/);
  assert.match(manual,/\$hotkey\.Unregister\(\)/);
  assert.match(manual,/Application\]::RemoveMessageFilter/);
  assert.match(manual,/\$btnHint\.Add_Click/);
});
test('worker keeps one session alive instead of spawning one process per hint',()=>{
  assert.match(manual,/\$state\.Process = \$p/);
  assert.match(manual,/\$state\.Process\.StandardInput\.WriteLine\(\$command\)/);
  assert.match(manual,/\$state\.Process\.StandardInput\.WriteLine\('stop'\)/);
  assert.match(manual,/\$state\.Stopping/);
});
test('no blocking stdout read or WaitForExit in UI thread; timer handles async JSONL',()=>{
  assert.match(manual,/ReadLineAsync\(\)/);
  assert.match(manual,/\$poll\.Add_Tick/);
  assert.match(manual,/\$i -lt 8/);
  assert.doesNotMatch(manual,/\.(?:ReadLine|ReadToEnd|WaitForExit)\(/);
});
test('untrusted child responses are bounded and origin-scoped',()=>{
  assert.match(manual,/\$line\.Length -gt 8192/);
  assert.match(manual,/\$msg\.type -eq 'hint.ready'/);
  assert.match(manual,/\$msg\.stale -ne \$false/);
  assert.match(manual,/\$maxAllowedChars = if \(\$readyProf -eq 'extended'\) \{ 4000 \} else \{ 500 \}/);
  assert.match(manual,/\$msg\.shortAnswer\)\.Length -gt \$maxAllowedChars/);
  assert.match(manual,/\$msg\.origin -ne \$\(if\(\$isLive -or \$isOpenAITest -or \$DesktopMode -eq 'Live'\)/);
});
test('dynamic commands, per-command hotkeys, fast mode and WPF notification are wired',()=>{
  assert.match(manual,/RegisterCommand\(/);
  assert.match(manual,/WpfNotification\.ps1/);
  assert.match(manual,/FfFastModeCheck/);
  assert.match(manual,/FfLiveCommandsButton/);
  assert.match(manual,/FF_COMMANDS_FILE/);
});
test('source declares no-activation styles and has one clipboard write in Copy handler',()=>{
  assert.match(manual,/ShowWithoutActivation/);
  assert.match(manual,/p\.ExStyle \|= 0x08000000/);
  assert.equal((manual.match(/\[Windows\.Forms\.Clipboard\]::SetText/g)??[]).length,1);
  assert.match(manual,/\$copy\.Add_Click/);
});
test('actionable API failure codes pass UI validation and have user messages',()=>{
  const allowed=manual.match(/\$allowed = @\(([^\n]+)\)/)?.[1];
  assert.ok(allowed,'UI error-code validation not found');
  for(const code of ['ai_unauthorized','ai_timeout']) {
    assert.ok(allowed.includes("'"+code+"'"),code+' is rejected by UI');
    assert.match(manual,new RegExp('\\b'+code+"\\s*=\\s*'[^']+'"));
  }
});
test('closing app terminates worker, hides popup and clears transient answer',()=>{
  assert.match(manual,/\$Form\.Add_FormClosed/);
  assert.match(manual,/\$p\.Kill\(\)/);
  assert.match(manual,/\$state\.LastAnswer = ''/);
  assert.match(manual,/\$popup\.Dismiss\(\)/);
});
test('CI on Windows includes explicit launcher smoke alongside parser and worker tests',()=>{
  assert.match(winCi,/ci\\test-windows-live-ui\.ps1/);
  assert.match(winCi,/ci\\test-windows-live-manual\.ps1/);
});

test('FF-167/FF-168 WPF streaming locks Copy/Full, validates hint.delta ownership, and resets stream state on close/lock/cancel', () => {
  const wpfSrc = read('apps/desktop-windows-test/WpfNotification.ps1');
  assert.match(wpfSrc, /Set-FfWpfFormattedBody[\s\S]*?-PlainStream/);
  assert.match(wpfSrc, /SetStream\s*=\s*\{/);
  assert.match(wpfSrc, /if \(\$copyBtn\.IsEnabled\) \{ \$copyBtn\.IsEnabled = \$false \}/);
  assert.match(wpfSrc, /if \(\$fullBtn\.IsEnabled\) \{ \$fullBtn\.IsEnabled = \$false \}/);
  assert.match(manual, /\$msg\.type -eq 'hint\.delta'/);
  assert.match(manual, /\[string\]\$msg\.jobId -ceq \$state\.PendingJobId/);
  assert.match(manual, /\[string\]\$msg\.operationId -ceq \$state\.DesktopRequest/);
  assert.match(manual, /\$presentStreamNotice\s*=\s*\{[\s\S]*?\$copy\.Enabled = \$false[\s\S]*?\$full\.Enabled = \$false[\s\S]*?& \$wpfNotice\.SetStream/);
  assert.match(manual, /\$resetStream\s*=\s*\{[\s\S]*?\$state\.StreamText = ''[\s\S]*?\$state\.StreamSeq = 0/);
  assert.match(manual, /\$handleSessionLock[\s\S]*?& \$resetStream/);
});

test('pure WPF Command Studio, dark tray menu, leftover dialog cleanup, configurable action hotkeys & mouse hook are wired', () => {
  const editor = read('apps/desktop-windows-test/Edytor-polecen.ps1');
  const cmds = read('apps/desktop-windows-test/Commands.ps1');
  assert.doesNotMatch(editor, /New-Object\s+Windows\.Forms\.Form|ElementHost/);
  assert.match(editor, /<Window\s+xmlns=/);
  assert.match(editor, /Microsoft\.Win32\.(?:Open|Save)FileDialog/);
  assert.match(editor, /Assert-FirefliesActionShortcuts/);
  assert.doesNotMatch(manual, /New-Object\s+Windows\.Forms\.Form/);
  assert.match(manual, /FfDarkTrayRenderer/);
  assert.match(manual, /FfMouseButtonHook/);
  assert.match(manual, /Read-FirefliesActionShortcuts/);
  assert.match(cmds, /Get-DefaultFirefliesActionShortcuts/);
  assert.match(cmds, /Save-FirefliesActionShortcuts/);
});

test('1-click Fireflies FF-011 flag launcher uses CRLF ASCII batch, safe startup check, and authentic image validation', () => {
  const flagCmd = read('START-FIREFLIES-FF011.cmd');
  const flagPs = read('scripts/Start-FirefliesWithFlag.ps1');
  assert.doesNotMatch(flagCmd, /[^\x00-\x7F]|(?<!\r)\n|\r(?!\n)|ExecutionPolicy|Unblock-File/i);
  assert.match(flagCmd, /Start-FirefliesWithFlag\.ps1" -EnsureOnly/);
  assert.doesNotMatch(flagPs, /[^\x00-\x7F]/);
  assert.match(flagPs, /FirefliesLaunchProfile\.ps1/);
  assert.match(flagPs, /\^Fireflies\\\.ai\\b/);
  assert.match(flagPs, /Get-FfLiveAssistWindows[\s\S]+active_recording/);
  assert.match(launcher, /if \(\$DesktopMode -eq 'Live'\)[\s\S]+Start-FirefliesWithFlag\.ps1[\s\S]+-EnsureOnly/);
});

function xamlControlPath(source, controlName) {
  // Track actual ancestors and grid definitions inside each XAML here-string.
  for (const [,xaml] of source.matchAll(/^\s*\$xaml = @'\r?\n([\s\S]*?)\r?\n'@/gm)) {
    const stack = [];
    let path;
    for (const [tag,closing,type,attributes] of xaml.matchAll(/<!--[\s\S]*?-->|<(\/?)([\w:.]+)((?:[^<>"']|"[^"]*"|'[^']*')*)>/g)) {
      if (!type) continue;
      if (closing) {
        assert.equal(stack.pop()?.type,type);
        continue;
      }
      const props = Object.fromEntries([...attributes.matchAll(/([\w:.]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)]
        .map(([,key,doubleQuoted,singleQuoted])=>[key,doubleQuoted ?? singleQuoted]));
      const node = {type,props,children:[]};
      stack.at(-1)?.children.push(node);
      if (props['x:Name'] === controlName) path = [...stack,node];
      if (!tag.endsWith('/>')) stack.push(node);
    }
    if (path) return path;
  }
  assert.fail(`Missing XAML control: ${controlName}`);
}

test('no_active_recording suppresses fireflies_launch when Fireflies UIA is ok and keeps footer/card diagnostics untruncated', () => {
  const wpf = read('apps/desktop-windows-test/WpfNotification.ps1');
  assert.doesNotMatch(wpf.replace(/^\uFEFF/, ''), /[^\x00-\x7F]/);
  const footerPath = xamlControlPath(wpf,'FooterStatusText');
  const [statusGrid,status] = footerPath.slice(-2);
  assert.equal(status.type,'TextBlock');
  assert.equal(status.props['Grid.Column'],'1');
  assert.equal(status.props.TextWrapping,'Wrap','Footer status must wrap');
  assert.equal(status.props.TextTrimming ?? 'None','None','Footer status must not trim text');
  assert.equal(statusGrid.type,'Grid');
  assert.equal(statusGrid.props['Grid.Column'],'0');
  assert.equal(statusGrid.props.VerticalAlignment,'Center');
  for (const [i,element] of footerPath.entries()) {
    assert.notEqual(element.type,'StackPanel','Footer status needs a bounded width');
    assert.equal(element.props.Height ?? 'Auto','Auto',`${element.type} must not fix the footer height`);
    assert.equal(element.props.MaxHeight ?? 'Infinity','Infinity',`${element.type} must not cap the footer height`);
    if (element.type !== 'Grid') continue;
    const child = footerPath[i+1];
    const columns = element.children.find(node=>node.type === 'Grid.ColumnDefinitions');
    if (columns) {
      const column = columns.children[Number(child.props['Grid.Column'] ?? 0)];
      assert.ok(column,'Missing footer column definition');
      const width = column.props.Width ?? '*';
      assert.ok(width === '*' || (width.endsWith('*') && Number(width.slice(0,-1)) > 0),
        'Footer status must receive the remaining width');
    }
    const rows = element.children.find(node=>node.type === 'Grid.RowDefinitions');
    if (rows || child.props['Grid.Row'] !== undefined) {
      const row = rows?.children[Number(child.props['Grid.Row'] ?? 0)];
      assert.equal(row?.props.Height,'Auto','Footer status row must grow to fit wrapped text');
      assert.equal(row.props.MaxHeight ?? 'Infinity','Infinity','Footer status row height must not be capped');
    }
  }
  assert.doesNotMatch(wpf, /<StackPanel[^>]*>[\s\S]{0,220}<TextBlock x:Name="FooterStatusText"/);
  assert.match(wpf, /<TextBlock x:Name="SourceText"[\s\S]*?TextWrapping="Wrap"/);
  assert.doesNotMatch(wpf, /<TextBlock x:Name="SourceText"[^>]*CharacterEllipsis/);
  assert.match(manual, /cachedFirefliesDiagUtc|CachedFirefliesDiagUtc = \[DateTime\]::MinValue[\s\S]{1,180}ResolveErrorActionFn \$code \$diagTag/);
  assert.match(manual, /if \(\$_ -eq 'no_active_recording' -and \$null -ne \$state\.GetFirefliesDiagFn\)[\s\S]{1,180}\$ffDiag\.Level -eq 'ok'[\s\S]{1,80}Id = ''/);
  assert.match(manual, /obs:no_stop_button/);
});

test('Krok 1 + Krok 2 card follow-up, clipboard assist, meeting memory, wrap-up and explicit Notion write preview are wired', () => {
  const wpfMain = read('apps/desktop-windows-test/WpfNotification.ps1');
  const wpf = wpfMain + '\n' + read('scripts/WpfDialogs.ps1');
  const cmds = read('apps/desktop-windows-test/Commands.ps1');
  const roClient = read('integration/notion/notion-client.mjs');
  assert.match(wpfMain, /Import-FfWpfDialogsModule/);
  assert.match(wpf, /AdHocFollowUpToggle/);
  assert.match(wpf, /New-FfWpfWrapUpWindow/);
  assert.match(wpf, /Show-FfWpfNotionWritePreviewDialog/);
  assert.match(wpf, /BtnClipboardAssist/);
  assert.match(wpf, /BtnWrapUp/);
  assert.match(wpf, /MemoryBar/);
  assert.match(cmds, /clipboard_assist/);
  assert.match(cmds, /clipboardAssist/);
  assert.match(manual, /wrapup\.ready/);
  assert.match(manual, /memory\.status/);
  assert.match(manual, /notion\.written/);
  assert.match(manual, /notion\.write_schema/);
  assert.match(manual, /memory\.lines/);
  assert.match(manual, /GetForegroundWindowTitle/);
  assert.match(manual, /StartsWith\('external '/);
  assert.match(manual, /StartsWith\('notion-write '/);
  assert.match(manual, /Show-FfWpfNotionWritePreviewDialog/);
  assert.match(wpf, /New-FfWpfMemoryTimelineWindow/);
  assert.match(wpf, /Show-FfWpfClipboardActionDialog/);
  assert.match(wpf, /SetWrapUpData/);
  assert.match(cmds, /Update-FfBudgetPricingValidity/);
  assert.doesNotMatch(roClient, /notion-writer/);
  const lm = read('integration/live-manual.mjs');
  const nSvc = read('integration/notion/notion-service.mjs');
  const mem = read('integration/live/meeting-memory.mjs');
  assert.match(lm, /!line\.startsWith\('notion-write'\)/);
  assert.match(lm, /action === 'window-context'/);
  assert.match(manual, /syncActiveWindowContextToWorker/);
  assert.match(manual, /ActiveMeetingWindowTitle/);
  assert.match(manual, /-FollowUp:\(\[bool\]\$spec\.FollowUp\)/);
  assert.match(nSvc, /needsClientPick/);
  assert.match(mem, /export function extractSpeakersFromText/);
});

test('Live Desktop UI leaves running Fireflies intact and clears stale fix cards on success', () => {
  assert.match(manual, /AutoFirefliesFixAttempted = \$false/);
  assert.match(manual, /\$argMode = '-EnsureOnly'/);
  assert.doesNotMatch(manual, /-RestartIfIdle/);
  assert.doesNotMatch(read('scripts/Start-FirefliesWithFlag.ps1'), /Stop-Process|CloseMainWindow/);
  assert.match(manual, /\$maybeAutoEnsureFireflies = \{/);
  assert.match(manual, /FF_SKIP_FIREFLIES_FLAG_LAUNCH -eq '1'/);
  assert.match(manual, /if \(\$isDesktop -and \$DesktopMode -eq 'Live'\) \{[\s\S]{1,120}\$maybeAutoEnsureFireflies[\s\S]{1,80}& \$start/);
  assert.match(manual, /if \(\$isDesktop -and \$DesktopMode -eq 'Live'\) \{\s*try \{ \[void\]\(& \$maybeAutoEnsureFireflies\) \} catch \{\}/);
  assert.match(manual, /fireflies_not_running','panel_state_unknown'[\s\S]*?'no_active_recording'/);
  assert.match(manual, /\$hadFfFixCard -and \$null -ne \$(?:wpfNotice|fxNoticeRef2)/);
  assert.match(manual, /\$code -eq 'cancelled' -or \$code -eq 'busy'/);
  const flagLauncher = read('scripts/Start-FirefliesWithFlag.ps1');
  assert.match(flagLauncher, /Get-FfLightweightVersion/);
  assert.match(flagLauncher, /if \(\$rows\.Count -gt 0\) \{[\s\S]*?Find-FfImage \$rows \$roots[\s\S]*?already_flagged/);
  const wpf = read('apps/desktop-windows-test/WpfNotification.ps1');
  assert.match(wpf, /\$alreadyStreaming = \(\$ctx\.IsBusy/);
  assert.match(manual, /SessionUnlock/);
  assert.match(manual, /add_PowerModeChanged/);
  assert.match(manual, /remove_PowerModeChanged/);
  assert.match(manual, /SimulateSessionUnlock/);
  assert.match(manual, /ResumeOnUnlock/);
  assert.match(read('integration/live-manual.mjs'), /action === 'prewarm'/);
});

test('FF-197: complete cards keep manual Copy without copying on arrival',()=>{
  const ready=manual.slice(manual.indexOf('$state.LastSourceLabel = $srcText'),manual.lastIndexOf('& $syncCardHistoryControls'));
  assert.match(ready,/\$isShortComplete = if .*shortAnswerIsComplete.*else \{ \$true \}[\s\S]*\$cardCanCopy = \(\$isShortComplete -or \$hasFullMd\)/);
  assert.doesNotMatch(manual,/& \$copyAnswerToClipboard \$true/);
  assert.match(manual,/& \$copyAnswerToClipboard \$false/);
});

test('Live Desktop WPF Notion callbacks use late-bound $state refs and stop() preserves DPAPI disk cache', () => {
  const noticeBlockStart = manual.indexOf('$wpfNotice = New-FfWpfNotification');
  const noticeBlockEnd = manual.indexOf('& $wpfNotice.SetCommands', noticeBlockStart);
  assert.ok(noticeBlockStart > 0 && noticeBlockEnd > noticeBlockStart, 'New-FfWpfNotification block found');
  const noticeBlock = manual.slice(noticeBlockStart, noticeBlockEnd);
  assert.doesNotMatch(noticeBlock, /&\s+\$sendCommand\b/, 'WPF callbacks must not capture unassigned $sendCommand before its definition');
  assert.doesNotMatch(noticeBlock, /&\s+\$openNotionWritePreview\b/, 'WPF callbacks must not capture unassigned $openNotionWritePreview before its definition');
  assert.match(noticeBlock, /\$state\.SendCommandFn/);
  assert.match(noticeBlock, /\$state\.OpenNotionWritePreviewFn/);
  assert.match(manual, /SendCommandFn\s*=\s*\$null/);
  assert.match(manual, /OpenNotionWritePreviewFn\s*=\s*\$null/);
  assert.match(manual, /\$state\.SendCommandFn\s*=\s*\$sendCommand/);
  assert.match(manual, /\$state\.OpenNotionWritePreviewFn\s*=\s*\$openNotionWritePreview/);
  assert.match(manual, /backgroundSyncPending/);
  assert.match(manual, /\$isNotionOnlyMsg\s*=\s*\(/);
  assert.match(manual, /\$lbl -replace '\^Notion\\b', 'Tylko Notion'/);
  const lm = read('integration/live-manual.mjs');
  assert.match(lm, /notionService\?\.clear\?\.\(\{\s*preserveDiskCache:\s*true\s*\}\)/);
});
