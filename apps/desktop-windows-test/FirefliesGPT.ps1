#requires -version 5.1
# Derived TEST host: Live sessions are manual and require explicit opt-in for real API.
[CmdletBinding()]
param([switch]$AllowLive,[switch]$OpenAITest,[ValidateSet('','Demo','Live')][string]$DesktopMode='')
$ErrorActionPreference='Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw 'Uruchom program z parametrem -STA.' }
# R1-10: system DPI awareness before the first window, or Windows stretches the UI (blurry text).
. (Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'scripts\DpiAwareness.ps1') -DesktopHost:([bool]$DesktopMode)
[void](Enable-FfProcessDpiAwareness)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
if (-not $DesktopMode -and -not ('FFGV4Clipboard' -as [type])) {
Add-Type @'
using System.Runtime.InteropServices;
public static class FFGV4Clipboard { [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber(); }
'@
}
if (!(Test-Path 'Function:\Read-FirefliesCommands')) { . (Join-Path $PSScriptRoot 'Commands.ps1') }
$configPath=Join-Path (Join-Path $env:LOCALAPPDATA 'FirefliesGPT-v4') 'commands.json'
$mutexName='Local\FirefliesGPT-V4'
if ($DesktopMode) {
 $mutexName=if (-not [string]::IsNullOrWhiteSpace($env:FF_INSTANCE_MUTEX_NAME)) { [string]$env:FF_INSTANCE_MUTEX_NAME } else { 'Local\FfAssistant-P0' }
 $configPath=Join-Path $env:LOCALAPPDATA 'FfAssistant-P0\commands.json'
}
$mutex=New-Object Threading.Mutex($false,$mutexName)
$created=$false
try { $created=$mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $created=$true }
if(!$created){
 if($DesktopMode -eq 'Live'){
  $ev=$null
  try {
   if([Threading.EventWaitHandle]::TryOpenExisting('Local\FfAssistant-P0-Shutdown',[ref]$ev)){[void]$ev.Set();$ev.Dispose()}
  } catch {}
  $stale=@()
  try {
   $stale=@(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction Stop | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -match '(?:Start-Windows-LiveManual|FirefliesGPT)\.ps1' -and $_.CommandLine -match 'DesktopMode(?:\s+|:)[''"]?Live[''"]?' })
  } catch { $stale=@() }
  foreach($sp in $stale){
   $spId=[int]$sp.ProcessId
   try {
    $gp=Get-Process -Id $spId -ErrorAction SilentlyContinue
    if($gp -and $gp.MainWindowHandle -ne [IntPtr]::Zero){[void]$gp.CloseMainWindow()}
   } catch {}
  }
  $waitUntil=[DateTime]::UtcNow.AddMilliseconds(2200)
  while([DateTime]::UtcNow -lt $waitUntil){
   try { $created=$mutex.WaitOne(120) } catch [Threading.AbandonedMutexException] { $created=$true }
   if($created){break}
  }
  if(!$created){
   foreach($sp in $stale){
    $spId=[int]$sp.ProcessId
    try {
     $cnList=@(Get-CimInstance Win32_Process -Filter ("ParentProcessId="+$spId+" AND Name='node.exe'") -ErrorAction SilentlyContinue)
     foreach($cn in $cnList){if($cn.CommandLine -match 'live-manual\.mjs'){Stop-Process -Id ([int]$cn.ProcessId) -Force -ErrorAction SilentlyContinue}}
     if(Get-Process -Id $spId -ErrorAction SilentlyContinue){Stop-Process -Id $spId -Force -ErrorAction SilentlyContinue}
    } catch {}
   }
   try { $created=$mutex.WaitOne(2500) } catch [Threading.AbandonedMutexException] { $created=$true }
  }
 } else {
  if ([string]$env:FF_NO_GUI_PROMPTS -ne '1') {
   [Windows.Forms.MessageBox]::Show('Program jest już uruchomiony.','Fireflies GPT')|Out-Null
  }
 }
 if(!$created){$mutex.Dispose();exit 1}
}
$copyProcess=$null;$apiWorker=$null;$apiRunspace=$null;$apiAsync=$null;$copyBefore=0;$apiBefore=0
try {
 [Windows.Forms.Application]::EnableVisualStyles()
 if ($ExecutionContext.SessionState.PSVariable.GetValue('global:FfBootClock')) { $global:FfBootStages.native_ms = $global:FfBootClock.ElapsedMilliseconds }
 $commands=@(Read-FirefliesCommands $configPath | Where-Object {$_.Enabled})
 if($commands.Count -eq 0){throw 'Nie ma włączonych poleceń.'}
 $form=New-Object Windows.Forms.Form;$form.Text='Ff Assistant — podpowiedzi (wersja testowa)';$form.StartPosition='CenterScreen';$form.ClientSize=New-Object Drawing.Size(700,540);$form.MinimumSize=New-Object Drawing.Size(700,540);$form.BackColor=[Drawing.Color]::FromArgb(28,27,37);$form.ForeColor=[Drawing.Color]::White;$form.Font=New-Object Drawing.Font('Segoe UI',10);$form.KeyPreview=$true
 $title=New-Object Windows.Forms.Label;$title.Text='Fireflies GPT';$title.SetBounds(20,14,366,30);$title.Font=New-Object Drawing.Font('Segoe UI',14,[Drawing.FontStyle]::Bold);$title.ForeColor=[Drawing.Color]::FromArgb(199,173,255)
 $mode=New-Object Windows.Forms.ComboBox;$mode.SetBounds(20,53,365,30);$mode.DropDownStyle='DropDownList';if (!$DesktopMode) {foreach($c in $commands){[void]$mode.Items.Add([string]$c.Name)};$mode.SelectedIndex=0}
 $capture=New-Object Windows.Forms.Button;$capture.Text='Pobierz transkrypcję';$capture.SetBounds(400,50,270,36)
 $instruction=New-Object Windows.Forms.Label;$instruction.Text='Sprawdź tekst i pozostaw tylko fragment, który chcesz wysłać.';$instruction.SetBounds(20,98,650,30)
 $editor=New-Object Windows.Forms.TextBox;$editor.Multiline=$true;$editor.AcceptsReturn=$true;$editor.ScrollBars='Vertical';$editor.SetBounds(20,130,650,270);$editor.Anchor='Top, Bottom, Left, Right';$editor.BackColor=[Drawing.Color]::FromArgb(43,41,55);$editor.ForeColor=[Drawing.Color]::White;$editor.BorderStyle='FixedSingle'
 $status=New-Object Windows.Forms.Label;$status.Text='Tryb testowy — wybierz fragment przed wysłaniem.';$status.SetBounds(20,413,650,44);$status.Anchor='Bottom, Left, Right';$status.ForeColor=[Drawing.Color]::Silver
 $submit=New-Object Windows.Forms.Button;$submit.Text='Przetwórz wybrany tekst';$submit.SetBounds(20,475,235,40);$submit.Anchor='Bottom, Left';$submit.BackColor=[Drawing.Color]::FromArgb(112,79,193);$submit.ForeColor=[Drawing.Color]::White;$submit.FlatStyle='Flat'
 $copyAgain=New-Object Windows.Forms.Button;$copyAgain.Text='Kopiuj ponownie';$copyAgain.SetBounds(270,475,190,40);$copyAgain.Anchor='Bottom, Left';$copyAgain.Enabled=$false
 $settings=New-Object Windows.Forms.Button;$settings.Text='Polecenia';$settings.SetBounds(480,475,190,40);$settings.Anchor='Bottom, Right'
 foreach($c in @($title,$mode,$capture,$instruction,$editor,$status,$submit,$copyAgain,$settings)){$form.Controls.Add($c)}
 . (Join-Path $PSScriptRoot 'PanelStyle.ps1')
 Set-FirefliesPanelStyle -Form $form -Title $title -Mode $mode -Capture $capture -Instruction $instruction -Editor $editor -Status $status -Submit $submit -CopyAgain $copyAgain -Settings $settings
 # FF-102/108: persistent, manually-triggered session; default mode is synthetic.
 . (Join-Path $PSScriptRoot 'LiveManualUi.ps1')
 # Own taskbar identity (brand icon) instead of powershell.exe; must precede the first shown window.
 if (Test-Path 'Function:\Set-FfProcessAppIdentity') { [void](Set-FfProcessAppIdentity) }
 if (Test-Path 'Function:\Set-FfFormBrandIcon') { Set-FfFormBrandIcon -Form $form }
 if ($ExecutionContext.SessionState.PSVariable.GetValue('global:FfBootClock')) { $global:FfBootStages.scripts_ms = $global:FfBootClock.ElapsedMilliseconds }
 Register-FfLiveManualUi -Form $form -Status $status -Root (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) -AllowLive:$AllowLive -OpenAITest:$OpenAITest -DesktopMode $DesktopMode -DesktopPreview $editor -InitialDesktopCommands $commands
 # Test-only derived app: disable all legacy actions that touch Fireflies, the clipboard or OpenAI.
 $capture.Enabled=$false;$submit.Enabled=$false;$copyAgain.Enabled=$false;$settings.Enabled=$false;$mode.Enabled=$false
 $capture.Visible=$false;$mode.Visible=$false
 $submit.Visible=$false;$copyAgain.Visible=$false;$settings.Visible=$false
 $instruction.SetBounds(24,138,646,20)
 $editor.SetBounds(24,162,646,236)
 $editor.ReadOnly=$true;$editor.Text='TRYB DEMONSTRACYJNY (bez API)' + [Environment]::NewLine + [Environment]::NewLine + '1. Wybierz polecenie z listy lub kliknij Polecenia, aby skonfigurować skróty.' + [Environment]::NewLine + '2. Kliknij Uruchom demo.' + [Environment]::NewLine + '3. Kliknij Podpowiedź lub użyj skrótu (Ctrl+Alt+1/2/3/7).' + [Environment]::NewLine + '4. Wynik pojawi się w notyfikacji w stylu Fireflies.' + [Environment]::NewLine + [Environment]::NewLine + 'Aby zakończyć sesję, kliknij Zatrzymaj.'
 $instruction.Text='Podpowiedzi testowe. Nie wysyłamy danych do Fireflies ani OpenAI.'
 if ($OpenAITest) {
  $editor.Text='TEST OPENAI: używany jest wyłącznie przykładowy tekst spotkania. Naciśnij Test OpenAI, a następnie Podpowiedz. Każda podpowiedź może być płatna.'
  $instruction.Text='Test OpenAI: przykładowy tekst zostanie wysłany do OpenAI po kliknięciu Podpowiedz.'
 }
 if ($DesktopMode) {
  $form.Text='FF Assistant P0 - Fireflies Desktop'
  $editor.Clear()
  $instruction.Text=if ($DesktopMode -eq 'Live') {'Tryb szybki: 1 skrót wysyła do OpenAI i kopiuje odpowiedź. Odznacz Tryb szybki dla podglądu.'} else {'Test lokalny z przygotowanym fragmentem i odpowiedzią.'}
 }
 $title.Text='Ff Assistant'
 $status.Text='Tryb demonstracyjny. Gotowy do uruchomienia sesji.'
 if ($DesktopMode) { $status.Text='Kliknij Uruchom Desktop. Wybierz polecenie i kliknij Podpowiedz.' }
 if ($OpenAITest) { $status.Text='Test OpenAI: gotowy do uruchomienia sesji.' }
 if (-not $DesktopMode) {
 $timer=New-Object Windows.Forms.Timer;$timer.Interval=200
 $timer.Add_Tick({
  if($script:copyProcess -and $script:copyProcess.HasExited){
   $p=$script:copyProcess;$script:copyProcess=$null;$capture.Enabled=$true;$submit.Enabled=$true
   try { if($p.ExitCode -ne 0 -or [FFGV4Clipboard]::GetClipboardSequenceNumber() -eq $script:copyBefore -or ![Windows.Forms.Clipboard]::ContainsText()){throw 'Nie potwierdzono nowego tekstu.'};$text=[Windows.Forms.Clipboard]::GetText();if([string]::IsNullOrWhiteSpace($text)){throw 'Pusty tekst.'};$editor.Text=$text;$copyAgain.Enabled=$false;$status.Text='Sprawdź nagranie i pozostaw właściwy fragment. Żaden tekst nie został wysłany.' }
   catch {$status.Text='Nie udało się pobrać tekstu. Otwórz Transcript w aktywnym nagraniu. Nic nie wysłano.'} finally {$p.Dispose()}
  }
  if($script:copyProcess -and [DateTime]::UtcNow -gt $script:copyDeadline){try{$script:copyProcess.Kill()}catch{};$status.Text='Przekroczono czas kopiowania. Sprawdź Fireflies.'}
  if($script:apiAsync -and $script:apiAsync.IsCompleted){
   try {$out=@($script:apiWorker.EndInvoke($script:apiAsync));if($script:apiWorker.HadErrors){throw 'Błąd przetwarzania.'};if($out.Count -ne 1 -or [string]::IsNullOrWhiteSpace([string]$out[0])){throw 'Brak wyniku.'};$editor.Text=[string]$out[0];$copyAgain.Enabled=$true;if([FFGV4Clipboard]::GetClipboardSequenceNumber() -eq $script:apiBefore){try{[Windows.Forms.Clipboard]::SetText($editor.Text);$status.Text='Gotowe — wynik skopiowany.'}catch{$status.Text='Gotowe — użyj Kopiuj ponownie.'}}else{$status.Text='Gotowe — schowek zmieniono w trakcie. Użyj Kopiuj ponownie.'}}
   catch{$status.Text='Nie udało się przetworzyć tekstu. Schowek nie został zastąpiony.'}
   finally{$script:apiAsync=$null;$script:apiWorker.Dispose();$script:apiWorker=$null;$script:apiRunspace.Dispose();$script:apiRunspace=$null;$submit.Enabled=$true;$capture.Enabled=$true;$editor.ReadOnly=$false}
  }
 })
 $capture.Add_Click({
  try {$source=Join-Path $PSScriptRoot 'Copy-Transcript.ps1';if(!(Test-Path -LiteralPath $source)){throw 'Brak skryptu kopiowania.'};$script:copyBefore=[FFGV4Clipboard]::GetClipboardSequenceNumber();$info=New-Object Diagnostics.ProcessStartInfo;$info.FileName='powershell.exe';$info.Arguments='-NoLogo -NoProfile -NonInteractive -STA -File "'+$source+'"';$info.UseShellExecute=$false;$info.CreateNoWindow=$true;$script:copyProcess=[Diagnostics.Process]::Start($info);$script:copyDeadline=[DateTime]::UtcNow.AddSeconds(20);$capture.Enabled=$false;$submit.Enabled=$false;$status.Text='Pobieram transkrypcję…'}catch{$status.Text='Nie można rozpocząć kopiowania.'}
 })
 $submit.Add_Click({
  if([string]::IsNullOrWhiteSpace($editor.Text)){$status.Text='Wybierz niepusty tekst do przetworzenia.';return}
  try {$chosen=$commands[$mode.SelectedIndex];$script:apiBefore=[FFGV4Clipboard]::GetClipboardSequenceNumber();$script:apiRunspace=[runspacefactory]::CreateRunspace();$script:apiRunspace.Open();$script:apiWorker=[PowerShell]::Create();$script:apiWorker.Runspace=$script:apiRunspace;[void]$script:apiWorker.AddScript({param($module,$instruction,$inputText) $ErrorActionPreference='Stop';. $module;Invoke-FirefliesOpenAI -Instruction $instruction -InputText $inputText}).AddArgument((Join-Path $PSScriptRoot 'OpenAI.ps1')).AddArgument([string]$chosen.Prompt).AddArgument($editor.Text);$script:apiAsync=$script:apiWorker.BeginInvoke();$submit.Enabled=$false;$capture.Enabled=$false;$editor.ReadOnly=$true;$status.Text='Przetwarzam wybrany tekst…'}catch{$status.Text='Nie udało się rozpocząć przetwarzania.'}
 })
 $copyAgain.Add_Click({try{if([string]::IsNullOrWhiteSpace($editor.Text)){throw 'Pusty tekst.'};[Windows.Forms.Clipboard]::SetText($editor.Text);$status.Text='Skopiowano aktualny tekst.'}catch{$status.Text='Nie udało się skopiować tekstu.'}})
 $settings.Add_Click({[Windows.Forms.MessageBox]::Show('Zamknij to okno i uruchom Edytor-polecen.ps1. Zmiany wczytują się po ponownym uruchomieniu. Skróty nie są jeszcze rejestrowane.','Polecenia')|Out-Null})
 }
 $form.Add_KeyDown({if($_.KeyCode -eq [Windows.Forms.Keys]::Escape){$form.Close()}})
 if (-not (Test-Path 'Function:\Register-FfLiveManualUi')) {
  $form.Add_Shown({$timer.Start()})
 }
 if ($ExecutionContext.SessionState.PSVariable.GetValue('global:FfBootClock')) { $global:FfBootStages.controls_ms = $global:FfBootClock.ElapsedMilliseconds }
 [void][Windows.Forms.Application]::Run($form)
} finally {
 if($timer){$timer.Stop();$timer.Dispose()}
 if($copyProcess){try{if(!$copyProcess.HasExited){$copyProcess.Kill()}}catch{};$copyProcess.Dispose()}
 if($apiWorker){try{$apiWorker.Stop()}catch{};$apiWorker.Dispose()}
 if($apiRunspace){$apiRunspace.Dispose()}
 if($form -and -not $form.IsDisposed){$form.Dispose()}
 try{if($created){$mutex.ReleaseMutex()}}catch{};$mutex.Dispose()
}
