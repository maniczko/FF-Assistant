#requires -version 5.1
# Command Studio v1.0 for commands.json: search (150+), shortcut recorder + AltGr/conflict checks,
# outputMode/style/language/autoCopy, duplicate, import/export & .bak rollback.
param([string]$ConfigPath = '', [switch]$PassThru)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
. (Join-Path $PSScriptRoot 'Commands.ps1')
[Windows.Forms.Application]::EnableVisualStyles()
if ([string]::IsNullOrWhiteSpace($ConfigPath)) {
    $ConfigPath=Join-Path (Join-Path $env:LOCALAPPDATA 'FfAssistant-P0') 'commands.json'
}
try { $commands=New-Object Collections.ArrayList; foreach($c in @(Read-FirefliesCommands $ConfigPath)){[void]$commands.Add($c)} }
catch {
    if ($PassThru) { throw }
    [Windows.Forms.MessageBox]::Show('Nie można odczytać konfiguracji. Nie wprowadzono żadnych zmian.','FF Assistant')|Out-Null; exit 1
}

$bgPage=[Drawing.Color]::FromArgb(17,19,39)
$bgPanel=[Drawing.Color]::FromArgb(28,29,57)
$bgInput=[Drawing.Color]::FromArgb(37,39,72)
$fgMain=[Drawing.Color]::FromArgb(244,245,250)
$fgMuted=[Drawing.Color]::FromArgb(182,184,206)
$fgAccent=[Drawing.Color]::FromArgb(169,148,255)
$fgErr=[Drawing.Color]::FromArgb(255,158,171)
$ctaColor=[Drawing.Color]::FromArgb(117,82,232)

$form=New-Object Windows.Forms.Form
$form.Text='FF Assistant — Command Studio (polecenia i skróty)'
$form.StartPosition='CenterScreen'
$form.ClientSize=New-Object Drawing.Size(920,640)
$form.MinimumSize=New-Object Drawing.Size(840,580)
$form.BackColor=$bgPage
$form.ForeColor=$fgMain
$form.Font=New-Object Drawing.Font('Segoe UI',9.5)
$form.KeyPreview=$true

$title=New-Object Windows.Forms.Label;$title.Name='FfEdTitle';$title.Text='Polecenia i skróty';$title.SetBounds(20,14,290,30);$title.Font=New-Object Drawing.Font('Segoe UI',14,[Drawing.FontStyle]::Bold);$title.ForeColor=$fgAccent
$templateBox=New-Object Windows.Forms.ComboBox;$templateBox.Name='FfEdTemplateBox';$templateBox.SetBounds(318,16,204,26);$templateBox.DropDownStyle='DropDownList'
$builtinTemplates=@(Get-FirefliesCommandTemplates)
foreach($tpl in $builtinTemplates){ [void]$templateBox.Items.Add([string]$tpl.Name) }
if($templateBox.Items.Count -gt 0){ $templateBox.SelectedIndex=0 }
$addTemplateBtn=New-Object Windows.Forms.Button;$addTemplateBtn.Name='FfEdAddTpl';$addTemplateBtn.Text='Z szablonu';$addTemplateBtn.SetBounds(528,15,108,28)
$countBadge=New-Object Windows.Forms.Label;$countBadge.Name='FfEdCount';$countBadge.SetBounds(644,19,254,22);$countBadge.TextAlign='MiddleRight';$countBadge.ForeColor=$fgMuted;$countBadge.Anchor='Top, Left, Right'

$searchLabel=New-Object Windows.Forms.Label;$searchLabel.Text='Szukaj (nazwa / skrót / treść)';$searchLabel.SetBounds(20,50,250,20);$searchLabel.ForeColor=$fgMuted;$searchLabel.Font=New-Object Drawing.Font('Segoe UI',8.5)
$searchBox=New-Object Windows.Forms.TextBox;$searchBox.Name='FfEdSearch';$searchBox.SetBounds(20,72,265,26);$searchBox.BackColor=$bgInput;$searchBox.ForeColor=$fgMain;$searchBox.BorderStyle='FixedSingle'
$list=New-Object Windows.Forms.ListBox;$list.Name='FfEdList';$list.SetBounds(20,104,265,418);$list.BackColor=$bgPanel;$list.ForeColor=$fgMain;$list.Anchor='Top, Bottom, Left';$list.IntegralHeight=$false

$add=New-Object Windows.Forms.Button;$add.Name='FfEdAdd';$add.Text='Dodaj';$add.SetBounds(20,530,84,32);$add.Anchor='Left, Bottom'
$duplicate=New-Object Windows.Forms.Button;$duplicate.Name='FfEdDup';$duplicate.Text='Duplikuj';$duplicate.SetBounds(110,530,88,32);$duplicate.Anchor='Left, Bottom'
$remove=New-Object Windows.Forms.Button;$remove.Name='FfEdRemove';$remove.Text='Usuń';$remove.SetBounds(204,530,81,32);$remove.Anchor='Left, Bottom'
$importBtn=New-Object Windows.Forms.Button;$importBtn.Name='FfEdImport';$importBtn.Text='Importuj';$importBtn.SetBounds(20,572,84,30);$importBtn.Anchor='Left, Bottom'
$exportBtn=New-Object Windows.Forms.Button;$exportBtn.Name='FfEdExport';$exportBtn.Text='Eksportuj';$exportBtn.SetBounds(110,572,88,30);$exportBtn.Anchor='Left, Bottom'
$rollbackBtn=New-Object Windows.Forms.Button;$rollbackBtn.Name='FfEdRollback';$rollbackBtn.Text='Cofnij .bak';$rollbackBtn.SetBounds(204,572,81,30);$rollbackBtn.Anchor='Left, Bottom'

$nameLabel=New-Object Windows.Forms.Label;$nameLabel.Text='Nazwa';$nameLabel.SetBounds(306,50,260,20);$nameLabel.ForeColor=$fgMuted
$nameCounter=New-Object Windows.Forms.Label;$nameCounter.SetBounds(790,50,108,20);$nameCounter.TextAlign='MiddleRight';$nameCounter.ForeColor=$fgMuted;$nameCounter.Anchor='Top, Right';$nameCounter.Font=New-Object Drawing.Font('Segoe UI',8.5)
$name=New-Object Windows.Forms.TextBox;$name.Name='FfEdName';$name.SetBounds(306,72,592,28);$name.Anchor='Top, Left, Right';$name.MaxLength=80

$promptLabel=New-Object Windows.Forms.Label;$promptLabel.Text='Instrukcja dla OpenAI';$promptLabel.SetBounds(306,108,320,20);$promptLabel.ForeColor=$fgMuted
$promptCounter=New-Object Windows.Forms.Label;$promptCounter.SetBounds(750,108,148,20);$promptCounter.TextAlign='MiddleRight';$promptCounter.ForeColor=$fgMuted;$promptCounter.Anchor='Top, Right';$promptCounter.Font=New-Object Drawing.Font('Segoe UI',8.5)
$prompt=New-Object Windows.Forms.TextBox;$prompt.Name='FfEdPrompt';$prompt.SetBounds(306,130,592,130);$prompt.Multiline=$true;$prompt.ScrollBars='Vertical';$prompt.AcceptsReturn=$true;$prompt.Anchor='Top, Left, Right';$prompt.MaxLength=12000

$shortcutLabel=New-Object Windows.Forms.Label;$shortcutLabel.Text='Skrót globalny (np. Ctrl+Alt+1, Ctrl+Alt+F12)';$shortcutLabel.SetBounds(306,268,380,20);$shortcutLabel.ForeColor=$fgMuted
$shortcut=New-Object Windows.Forms.TextBox;$shortcut.Name='FfEdShortcut';$shortcut.SetBounds(306,290,230,28)
$recordBtn=New-Object Windows.Forms.Button;$recordBtn.Name='FfEdRecord';$recordBtn.Text='Nagraj skrót';$recordBtn.SetBounds(544,289,124,30)
$clearShortcutBtn=New-Object Windows.Forms.Button;$clearShortcutBtn.Name='FfEdClearSc';$clearShortcutBtn.Text='Wyczyść';$clearShortcutBtn.SetBounds(676,289,90,30)
$enabled=New-Object Windows.Forms.CheckBox;$enabled.Name='FfEdEnabled';$enabled.Text='Polecenie włączone';$enabled.SetBounds(774,291,134,26)

$shortcutWarn=New-Object Windows.Forms.Label;$shortcutWarn.Name='FfEdScWarn';$shortcutWarn.SetBounds(306,322,592,20);$shortcutWarn.ForeColor=$fgMuted;$shortcutWarn.Anchor='Top, Left, Right';$shortcutWarn.Font=New-Object Drawing.Font('Segoe UI',8.5)

$profileLabel=New-Object Windows.Forms.Label;$profileLabel.Text='Długość odpowiedzi';$profileLabel.SetBounds(306,348,284,20);$profileLabel.ForeColor=$fgMuted
$profileBox=New-Object Windows.Forms.ComboBox;$profileBox.Name='FfEdProfile';$profileBox.SetBounds(306,370,284,28);$profileBox.DropDownStyle='DropDownList'
[void]$profileBox.Items.Add('Rozszerzona (podsumowanie / tłumaczenie)')
[void]$profileBox.Items.Add('Krótka (1–2 zdania na żywo)')

$outLabel=New-Object Windows.Forms.Label;$outLabel.Text='Gdzie pokazać wynik';$outLabel.SetBounds(610,348,288,20);$outLabel.ForeColor=$fgMuted
$outBox=New-Object Windows.Forms.ComboBox;$outBox.Name='FfEdOutput';$outBox.SetBounds(610,370,288,28);$outBox.DropDownStyle='DropDownList'
[void]$outBox.Items.Add('Karta + Pełny wynik (both)')
[void]$outBox.Items.Add('Tylko mini-karta (widget)')
[void]$outBox.Items.Add('Otwórz pełny wynik (full)')

$styleLabel=New-Object Windows.Forms.Label;$styleLabel.Text='Styl odpowiedzi';$styleLabel.SetBounds(306,406,284,20);$styleLabel.ForeColor=$fgMuted
$styleBox=New-Object Windows.Forms.ComboBox;$styleBox.Name='FfEdStyle';$styleBox.SetBounds(306,428,284,28);$styleBox.DropDownStyle='DropDownList'
[void]$styleBox.Items.Add('Zwykły tekst (plain)')
[void]$styleBox.Items.Add('Nagłówki i listy (structured)')
[void]$styleBox.Items.Add('Tabela + punkty (table)')

$langLabel=New-Object Windows.Forms.Label;$langLabel.Text='Język wyniku';$langLabel.SetBounds(610,406,140,20);$langLabel.ForeColor=$fgMuted
$langBox=New-Object Windows.Forms.ComboBox;$langBox.Name='FfEdLang';$langBox.SetBounds(610,428,140,28);$langBox.DropDownStyle='DropDownList'
[void]$langBox.Items.Add('auto')
[void]$langBox.Items.Add('pl')
[void]$langBox.Items.Add('en')
[void]$langBox.Items.Add('fr')

$autoCopyChk=New-Object Windows.Forms.CheckBox;$autoCopyChk.Name='FfEdAutoCopy';$autoCopyChk.Text='Auto-kopiuj';$autoCopyChk.SetBounds(762,430,136,26)

$useNotionChk=New-Object Windows.Forms.CheckBox;$useNotionChk.Name='FfEdUseNotion';$useNotionChk.Text='Kontekst Notion (V1.1)';$useNotionChk.SetBounds(306,466,184,26)
$notionModeLabel=New-Object Windows.Forms.Label;$notionModeLabel.Text='Tryb Notion:';$notionModeLabel.SetBounds(496,469,88,20);$notionModeLabel.ForeColor=$fgMuted
$notionModeBox=New-Object Windows.Forms.ComboBox;$notionModeBox.Name='FfEdNotionMode';$notionModeBox.SetBounds(586,465,146,28);$notionModeBox.DropDownStyle='DropDownList'
[void]$notionModeBox.Items.Add('auto')
[void]$notionModeBox.Items.Add('decisions')
[void]$notionModeBox.Items.Add('tasks')
[void]$notionModeBox.Items.Add('risks')
[void]$notionModeBox.Items.Add('reply')
$notionLimitLabel=New-Object Windows.Forms.Label;$notionLimitLabel.Text='Źródła:';$notionLimitLabel.SetBounds(744,469,56,20);$notionLimitLabel.ForeColor=$fgMuted
$notionLimitBox=New-Object Windows.Forms.ComboBox;$notionLimitBox.Name='FfEdNotionLimit';$notionLimitBox.SetBounds(804,465,94,28);$notionLimitBox.DropDownStyle='DropDownList'
foreach ($nl in 1..8) { [void]$notionLimitBox.Items.Add([string]$nl) }

$status=New-Object Windows.Forms.Label;$status.Name='FfEdStatus';$status.Text='Gotowe. Zmiany zapisywane są bezpiecznie z kopią .bak.';$status.SetBounds(306,508,592,48);$status.ForeColor=$fgMuted;$status.Anchor='Left, Right, Bottom'
$discardBtn=New-Object Windows.Forms.Button;$discardBtn.Name='FfEdDiscard';$discardBtn.Text='Odrzuć zmiany';$discardBtn.SetBounds(630,572,130,34);$discardBtn.Anchor='Right, Bottom'
$save=New-Object Windows.Forms.Button;$save.Name='FfEdSave';$save.Text='Zapisz';$save.SetBounds(772,572,126,34);$save.Anchor='Right, Bottom';$save.BackColor=$ctaColor;$save.ForeColor=[Drawing.Color]::White;$save.FlatStyle='Flat'

foreach($tb in @($name,$prompt,$shortcut,$searchBox)){
    $tb.BackColor=$bgInput;$tb.ForeColor=$fgMain;$tb.BorderStyle='FixedSingle'
}
foreach($cb in @($profileBox,$outBox,$styleBox,$langBox,$templateBox,$notionModeBox,$notionLimitBox)){
    $cb.BackColor=$bgInput;$cb.ForeColor=$fgMain;$cb.FlatStyle='Flat'
}
foreach($btn in @($add,$duplicate,$remove,$importBtn,$exportBtn,$rollbackBtn,$recordBtn,$clearShortcutBtn,$discardBtn,$addTemplateBtn)){
    $btn.FlatStyle='Flat';$btn.BackColor=[Drawing.Color]::FromArgb(42,44,82);$btn.ForeColor=$fgMain;$btn.FlatAppearance.BorderColor=[Drawing.Color]::FromArgb(72,74,122)
}

$edState = [pscustomobject]@{
    Updating = $false
    Current = -1
    Dirty = $false
    Recording = $false
    VisibleIndices = (New-Object Collections.ArrayList)
    DpiScaled = $false
}

$updateValidation = {
    $nameCounter.Text=([string]$name.Text.Length) + '/80'
    $promptCounter.Text=([string]$prompt.Text.Length) + '/12000'
    $activeCmdId = if($edState.Current -ge 0 -and $edState.Current -lt $commands.Count){ [string]$commands[$edState.Current].Id } else { '' }
    $warn = Get-FirefliesShortcutWarning -Shortcut $shortcut.Text -Commands @($commands.ToArray()) -ExcludeId $activeCmdId
    $shortcutWarn.ForeColor = $fgMuted
    if(-not $warn.valid){
        $shortcutWarn.ForeColor = $fgErr
        $shortcutWarn.Text = 'Nieprawidłowy format. Użyj Ctrl+Alt+(Shift)+F1..F24 lub A..Z / 0..9.'
    } elseif($warn.conflictName){
        $shortcutWarn.ForeColor = $fgErr
        $shortcutWarn.Text = 'Konflikt: skrót ' + $warn.normalized + ' używa aktywne polecenie „' + $warn.conflictName + '”.'
    } elseif($warn.altGr){
        $shortcutWarn.Text = 'Uwaga: Ctrl+Alt+litera w polskim układzie koliduje z AltGr (rozważ Ctrl+Alt+cyfra lub F1..F12).'
    } else {
        $shortcutWarn.Text = if($warn.normalized){ 'Skrót poprawny: ' + $warn.normalized } else { 'Brak skrótu (dostępne z listy / pigułek).' }
    }
    $countBadge.Text = 'Poleceń w profilu: ' + $commands.Count + $(if($edState.Dirty){'  |  Niezapisane zmiany'}else{''})
}.GetNewClosure()

$saveFields = {
    if($edState.Current -ge 0 -and $edState.Current -lt $commands.Count){
        $c=$commands[$edState.Current]
        $normShortcut = ConvertTo-NormalizedFirefliesShortcut $shortcut.Text
        $shortcut.Text = $normShortcut
        $c.Name=$name.Text;$c.Prompt=$prompt.Text;$c.Shortcut=$normShortcut;$c.Enabled=$enabled.Checked
        $pVal = if ($profileBox.SelectedIndex -eq 1) {'short'} else {'extended'}
        $oVal = switch ($outBox.SelectedIndex) { 1 {'widget'} 2 {'full'} default {'both'} }
        $sVal = switch ($styleBox.SelectedIndex) { 1 {'structured'} 2 {'table'} default {'plain'} }
        $lVal = if ($langBox.SelectedIndex -ge 0) { [string]$langBox.SelectedItem } else { 'auto' }
        $acVal = [bool]$autoCopyChk.Checked
        $unVal = [bool]$useNotionChk.Checked
        $nmVal = if ($notionModeBox.SelectedIndex -ge 0) { [string]$notionModeBox.SelectedItem } else { 'auto' }
        $nlVal = if ($notionLimitBox.SelectedIndex -ge 0) { [int][string]$notionLimitBox.SelectedItem } else { 5 }
        foreach($kv in @{Profile=$pVal;OutputMode=$oVal;Style=$sVal;Language=$lVal;AutoCopy=$acVal;UseNotion=$unVal;NotionMode=$nmVal;NotionLimit=$nlVal}.GetEnumerator()){
            if ($null -eq $c.PSObject.Properties[$kv.Key]) { $c | Add-Member -NotePropertyName $kv.Key -NotePropertyValue $kv.Value }
            else { $c.($kv.Key) = $kv.Value }
        }
    }
}.GetNewClosure()

$loadSelected = {
    $edState.Updating=$true
    try {
        if($edState.Current -ge 0 -and $edState.Current -lt $commands.Count){
            $c=ConvertTo-NormalizedFirefliesCommand $commands[$edState.Current]
            $commands[$edState.Current]=$c
            $name.Text=$c.Name;$prompt.Text=$c.Prompt;$shortcut.Text=$c.Shortcut;$enabled.Checked=$c.Enabled
            $profileBox.SelectedIndex = if ($c.Profile -eq 'short') { 1 } else { 0 }
            $outBox.SelectedIndex = switch ($c.OutputMode) { 'widget' {1} 'full' {2} default {0} }
            $styleBox.SelectedIndex = switch ($c.Style) { 'structured' {1} 'table' {2} default {0} }
            $li = $langBox.Items.IndexOf([string]$c.Language)
            $langBox.SelectedIndex = if ($li -ge 0) { $li } else { 0 }
            $autoCopyChk.Checked = [bool]$c.AutoCopy
            $useNotionChk.Checked = [bool]$c.UseNotion
            $nmi = $notionModeBox.Items.IndexOf([string]$c.NotionMode)
            $notionModeBox.SelectedIndex = if ($nmi -ge 0) { $nmi } else { 0 }
            $nli = $notionLimitBox.Items.IndexOf([string]$c.NotionLimit)
            $notionLimitBox.SelectedIndex = if ($nli -ge 0) { $nli } else { 4 }
        }
    } finally { $edState.Updating=$false }
    & $updateValidation
}.GetNewClosure()

$refreshList = {
    param([int]$targetModelIndex)
    $edState.Updating=$true
    $list.Items.Clear()
    $edState.VisibleIndices.Clear()
    $q = ([string]$searchBox.Text).Trim()
    $selListIdx = -1
    for($i=0; $i -lt $commands.Count; $i++){
        $c=$commands[$i]
        if($q){
            $hay = ([string]$c.Name + ' ' + [string]$c.Shortcut + ' ' + [string]$c.Id + ' ' + [string]$c.Prompt)
            if($hay.IndexOf($q, [StringComparison]::OrdinalIgnoreCase) -lt 0){ continue }
        }
        [void]$edState.VisibleIndices.Add($i)
        $prefix = if($c.Enabled){''}else{'[wył.] '}
        $lbl = $prefix + [string]$c.Name
        if ($c.Shortcut) { $lbl += ' [' + [string]$c.Shortcut + ']' }
        [void]$list.Items.Add($lbl)
        if($i -eq $targetModelIndex){ $selListIdx = $list.Items.Count - 1 }
    }
    $edState.Updating=$false
    if($selListIdx -ge 0){ $list.SelectedIndex=$selListIdx }
    elseif($list.Items.Count -gt 0){ $list.SelectedIndex=0 }
    else { $edState.Current = -1 }
    if($list.SelectedIndex -ge 0){
        $edState.Current = [int]$edState.VisibleIndices[$list.SelectedIndex]
        & $loadSelected
    }
    & $updateValidation
}.GetNewClosure()

$markDirty = {
    if(-not $edState.Updating){
        $edState.Dirty=$true
        & $updateValidation
    }
}.GetNewClosure()
$name.Add_TextChanged($markDirty)
$prompt.Add_TextChanged($markDirty)
$shortcut.Add_TextChanged($markDirty)
$enabled.Add_CheckedChanged($markDirty)
$profileBox.Add_SelectedIndexChanged($markDirty)
$outBox.Add_SelectedIndexChanged($markDirty)
$styleBox.Add_SelectedIndexChanged($markDirty)
$langBox.Add_SelectedIndexChanged($markDirty)
$autoCopyChk.Add_CheckedChanged($markDirty)
$useNotionChk.Add_CheckedChanged($markDirty)
$notionModeBox.Add_SelectedIndexChanged($markDirty)
$notionLimitBox.Add_SelectedIndexChanged($markDirty)
$searchBox.Add_TextChanged({
    if($edState.Current -ge 0){ & $saveFields }
    & $refreshList $edState.Current
}.GetNewClosure())

$list.Add_SelectedIndexChanged({
    if($edState.Updating -or $list.SelectedIndex -lt 0){ return }
    & $saveFields
    $edState.Current=[int]$edState.VisibleIndices[$list.SelectedIndex]
    & $loadSelected
}.GetNewClosure())

$add.Add_Click({
    & $saveFields
    $newCmd=[pscustomobject]@{Id=('custom_'+[guid]::NewGuid().ToString('N').Substring(0,12));Name='Nowe polecenie';Prompt='';Shortcut='';Enabled=$false;Profile='extended';OutputMode='both';Language='auto';Style='plain';Length='standard';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14}
    [void]$commands.Add($newCmd)
    $edState.Dirty=$true
    & $refreshList ($commands.Count - 1)
}.GetNewClosure())

$addTemplateBtn.Add_Click({
    if($templateBox.SelectedIndex -lt 0 -or $templateBox.SelectedIndex -ge $builtinTemplates.Count){ return }
    & $saveFields
    $tpl=$builtinTemplates[$templateBox.SelectedIndex]
    $candId=[string]$tpl.Id
    $existingIds=@($commands | ForEach-Object { ([string]$_.Id).ToLowerInvariant() })
    if($candId.ToLowerInvariant() -in $existingIds){
        $candId=$candId + '_' + [guid]::NewGuid().ToString('N').Substring(0,6)
    }
    $clone=[pscustomobject]@{
        Id=$candId;Name=[string]$tpl.Name;Prompt=[string]$tpl.Prompt;Shortcut='';Enabled=$false
        Profile=[string]$tpl.Profile;OutputMode=[string]$tpl.OutputMode;Language=[string]$tpl.Language
        Style=[string]$tpl.Style;Length=[string]$tpl.Length;TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14
        UseNotion=$(if ($null -ne $tpl.PSObject.Properties['UseNotion']) { [bool]$tpl.UseNotion } else { $false })
        NotionMode=$(if ($null -ne $tpl.PSObject.Properties['NotionMode']) { [string]$tpl.NotionMode } else { 'auto' })
        NotionLimit=$(if ($null -ne $tpl.PSObject.Properties['NotionLimit']) { [int]$tpl.NotionLimit } else { 5 })
    }
    [void]$commands.Add($clone)
    $edState.Dirty=$true
    $status.ForeColor=$fgAccent
    $status.Text='Dodano szablon „' + $clone.Name + '” (domyślnie wyłączony bez skrótu — możesz go dostosować i włączyć).'
    & $refreshList ($commands.Count - 1)
}.GetNewClosure())

$duplicate.Add_Click({
    if($edState.Current -lt 0){ return }
    & $saveFields
    $src=$commands[$edState.Current]
    $clone=[pscustomobject]@{
        Id=('custom_'+[guid]::NewGuid().ToString('N').Substring(0,12))
        Name=(([string]$src.Name).Trim() + ' (kopia)').Substring(0, [Math]::Min(80, ([string]$src.Name).Trim().Length + 8))
        Prompt=[string]$src.Prompt
        Shortcut=''
        Enabled=$false
        Profile=[string]$src.Profile
        OutputMode=[string]$src.OutputMode
        Language=[string]$src.Language
        Style=[string]$src.Style
        Length=$(if ($null -ne $src.PSObject.Properties['Length'] -and [string]$src.Length) { [string]$src.Length } else { 'concise' })
        TriggerMode=[string]$src.TriggerMode
        AutoCopy=$false
        AutoHideSeconds=$src.AutoHideSeconds
        UseNotion=$(if ($null -ne $src.PSObject.Properties['UseNotion']) { [bool]$src.UseNotion } else { $false })
        NotionMode=$(if ($null -ne $src.PSObject.Properties['NotionMode'] -and [string]$src.NotionMode) { [string]$src.NotionMode } else { 'auto' })
        NotionLimit=$(if ($null -ne $src.PSObject.Properties['NotionLimit'] -and [int]$src.NotionLimit -gt 0) { [int]$src.NotionLimit } else { 5 })
    }
    [void]$commands.Add($clone)
    $edState.Dirty=$true
    $status.ForeColor=$fgMuted
    $status.Text='Zduplikowano polecenie (bezpiecznie wyłączone i bez skrótu).'
    & $refreshList ($commands.Count - 1)
}.GetNewClosure())

$remove.Add_Click({
    if($edState.Current -lt 0){ return }
    if($commands.Count -le 1){
        [Windows.Forms.MessageBox]::Show('Pozostaw co najmniej jedno polecenie.','FF Assistant')|Out-Null; return
    }
    $target=$commands[$edState.Current]
    if (-not $PassThru) {
        $confirm=[Windows.Forms.MessageBox]::Show(('Usunąć polecenie „' + [string]$target.Name + '”?'),'Potwierdź usunięcie',[Windows.Forms.MessageBoxButtons]::YesNo,[Windows.Forms.MessageBoxIcon]::Question)
        if($confirm -ne [Windows.Forms.DialogResult]::Yes){ return }
    }
    $index=$edState.Current
    $commands.RemoveAt($index)
    $edState.Dirty=$true
    $edState.Current=-1
    & $refreshList ([Math]::Min($index, $commands.Count - 1))
}.GetNewClosure())

$clearShortcutBtn.Add_Click({
    $edState.Recording=$false
    $recordBtn.Text='Nagraj skrót'
    $shortcut.Text=''
    $edState.Dirty=$true
    & $updateValidation
}.GetNewClosure())

$recordBtn.Add_Click({
    $edState.Recording = -not $edState.Recording
    if($edState.Recording){
        $recordBtn.Text='Nasłuch (Esc=anuluj)'
        $status.ForeColor=$fgAccent
        $status.Text='Naciśnij kombinację Ctrl+Alt+(Shift)+klawisz (F1..F24, A..Z, 0..9). Esc anuluje.'
    } else {
        $recordBtn.Text='Nagraj skrót'
        $status.ForeColor=$fgMuted
        $status.Text='Zatrzymano nagrywanie skrótu.'
    }
}.GetNewClosure())

$form.Add_KeyDown({
    if($edState.Recording){
        $_.SuppressKeyPress=$true
        $_.Handled=$true
        if($_.KeyCode -eq [Windows.Forms.Keys]::Escape){
            $edState.Recording=$false
            $recordBtn.Text='Nagraj skrót'
            $status.ForeColor=$fgMuted
            $status.Text='Anulowano nagrywanie skrótu.'
            return
        }
        $mods = @([Windows.Forms.Keys]::ControlKey,[Windows.Forms.Keys]::Menu,[Windows.Forms.Keys]::ShiftKey,[Windows.Forms.Keys]::LControlKey,[Windows.Forms.Keys]::RControlKey,[Windows.Forms.Keys]::LMenu,[Windows.Forms.Keys]::RMenu,[Windows.Forms.Keys]::LShiftKey,[Windows.Forms.Keys]::RShiftKey,[Windows.Forms.Keys]::LWin,[Windows.Forms.Keys]::RWin)
        if($_.KeyCode -in $mods){ return }
        if(-not ($_.Control -and $_.Alt)){
            $status.ForeColor=$fgErr
            $status.Text='Wymagany skrót z Ctrl+Alt (+ opcjonalnie Shift), np. Ctrl+Alt+F8.'
            return
        }
        $kc = $_.KeyCode
        $token = ''
        if($kc -ge [Windows.Forms.Keys]::A -and $kc -le [Windows.Forms.Keys]::Z){ $token = $kc.ToString().ToUpperInvariant() }
        elseif($kc -ge [Windows.Forms.Keys]::D0 -and $kc -le [Windows.Forms.Keys]::D9){ $token = ([string][int]($kc - [Windows.Forms.Keys]::D0)) }
        elseif($kc -ge [Windows.Forms.Keys]::NumPad0 -and $kc -le [Windows.Forms.Keys]::NumPad9){ $token = ([string][int]($kc - [Windows.Forms.Keys]::NumPad0)) }
        elseif($kc -ge [Windows.Forms.Keys]::F1 -and $kc -le [Windows.Forms.Keys]::F24){ $token = $kc.ToString().ToUpperInvariant() }
        if(-not $token){
            $status.ForeColor=$fgErr
            $status.Text='Nieobsługiwany klawisz. Użyj A..Z, 0..9 lub F1..F24.'
            return
        }
        $captured = 'Ctrl+Alt+' + $(if($_.Shift){'Shift+'}else{''}) + $token
        $shortcut.Text = ConvertTo-NormalizedFirefliesShortcut $captured
        $edState.Recording=$false
        $recordBtn.Text='Nagraj skrót'
        $edState.Dirty=$true
        & $updateValidation
        $status.ForeColor=$fgMuted
        $status.Text='Nagrano skrót: ' + $shortcut.Text + '. Kliknij Zapisz, aby utrwalić.'
        return
    }
    if($_.KeyCode -eq [Windows.Forms.Keys]::Escape){ $form.Close() }
}.GetNewClosure())

$save.Add_Click({
    try {
        & $saveFields
        Save-FirefliesCommands -Path $ConfigPath -Commands @($commands.ToArray())
        $edState.Dirty=$false
        & $refreshList $edState.Current
        $status.ForeColor=$fgAccent
        $status.Text='Zapisano konfigurację poleceń i utworzono kopię zapasową .bak.'
    } catch {
        $status.ForeColor=$fgErr
        $status.Text=[string]$_.Exception.Message
        if(-not $PassThru){
            [Windows.Forms.MessageBox]::Show($_.Exception.Message,'Nie zapisano konfiguracji',[Windows.Forms.MessageBoxButtons]::OK,[Windows.Forms.MessageBoxIcon]::Warning)|Out-Null
        }
    }
}.GetNewClosure())

$discardBtn.Add_Click({
    try {
        $commands.Clear()
        foreach($c in @(Read-FirefliesCommands $ConfigPath)){ [void]$commands.Add($c) }
        $edState.Dirty=$false
        $edState.Current=-1
        & $refreshList 0
        $status.ForeColor=$fgMuted
        $status.Text='Odrzucono niezapisane zmiany i wczytano plik z dysku.'
    } catch {
        $status.ForeColor=$fgErr
        $status.Text=[string]$_.Exception.Message
    }
}.GetNewClosure())

$exportBtn.Add_Click({
    $dlg=New-Object Windows.Forms.SaveFileDialog
    try {
        $dlg.Filter='Plik JSON (*.json)|*.json'
        $dlg.FileName='ff-commands-export.json'
        if($dlg.ShowDialog($form) -eq 'OK'){
            & $saveFields
            Export-FirefliesCommands -Path $dlg.FileName -Commands @($commands.ToArray())
            $status.ForeColor=$fgAccent
            $status.Text='Wyeksportowano konfigurację poleceń (bez kluczy API).'
        }
    } catch {
        $status.ForeColor=$fgErr
        $status.Text=[string]$_.Exception.Message
    } finally { $dlg.Dispose() }
}.GetNewClosure())

$importBtn.Add_Click({
    $dlg=New-Object Windows.Forms.OpenFileDialog
    try {
        $dlg.Filter='Plik JSON (*.json)|*.json'
        if($dlg.ShowDialog($form) -eq 'OK'){
            $imported = @(Import-FirefliesCommands -SourcePath $dlg.FileName -TargetPath $ConfigPath)
            $commands.Clear()
            foreach($c in $imported){ [void]$commands.Add($c) }
            $edState.Dirty=$false
            $edState.Current=-1
            & $refreshList 0
            $status.ForeColor=$fgAccent
            $status.Text='Zaimportowano i zweryfikowano ' + $commands.Count + ' poleceń (poprzednia wersja w .bak).'
        }
    } catch {
        $status.ForeColor=$fgErr
        $status.Text='Import odrzucony (nie zmieniono pliku): ' + [string]$_.Exception.Message
    } finally { $dlg.Dispose() }
}.GetNewClosure())

$rollbackBtn.Add_Click({
    try {
        $restored = @(Restore-FirefliesCommandsBackup -Path $ConfigPath)
        $commands.Clear()
        foreach($c in $restored){ [void]$commands.Add($c) }
        $edState.Dirty=$false
        $edState.Current=-1
        & $refreshList 0
        $status.ForeColor=$fgAccent
        $status.Text='Przywrócono poprzednią konfigurację z kopii .bak.'
    } catch {
        $status.ForeColor=$fgErr
        $status.Text=[string]$_.Exception.Message
    }
}.GetNewClosure())

$form.Add_FormClosing({
    if ($PassThru -or -not $edState.Dirty) { return }
    $ans = [Windows.Forms.MessageBox]::Show('Masz niezapisane zmiany w poleceniach. Zapisać przed zamknięciem?','FF Assistant',[Windows.Forms.MessageBoxButtons]::YesNoCancel,[Windows.Forms.MessageBoxIcon]::Question)
    if ($ans -eq [Windows.Forms.DialogResult]::Cancel) { $_.Cancel = $true; return }
    if ($ans -eq [Windows.Forms.DialogResult]::Yes) {
        try { & $saveFields; Save-FirefliesCommands -Path $ConfigPath -Commands @($commands.ToArray()); $edState.Dirty=$false }
        catch { [Windows.Forms.MessageBox]::Show($_.Exception.Message,'Błąd zapisu',[Windows.Forms.MessageBoxButtons]::OK,[Windows.Forms.MessageBoxIcon]::Warning)|Out-Null; $_.Cancel=$true }
    }
}.GetNewClosure())

foreach($control in @($title,$templateBox,$addTemplateBtn,$countBadge,$searchLabel,$searchBox,$list,$add,$duplicate,$remove,$importBtn,$exportBtn,$rollbackBtn,$nameLabel,$nameCounter,$name,$promptLabel,$promptCounter,$prompt,$shortcutLabel,$shortcut,$recordBtn,$clearShortcutBtn,$enabled,$shortcutWarn,$profileLabel,$profileBox,$outLabel,$outBox,$styleLabel,$styleBox,$langLabel,$langBox,$autoCopyChk,$useNotionChk,$notionModeLabel,$notionModeBox,$notionLimitLabel,$notionLimitBox,$status,$discardBtn,$save)){
    $form.Controls.Add($control)
}

$form.Add_Shown({
    if ($edState.DpiScaled) { return }
    $edState.DpiScaled=$true
    $dpiScale = 1.0
    try { $g = $form.CreateGraphics(); try { $dpiScale = [Math]::Max(1.0, [double]$g.DpiX / 96.0) } finally { $g.Dispose() } } catch {}
    if ($dpiScale -gt 1.01) {
        $wa = [Windows.Forms.Screen]::FromControl($form).WorkingArea
        $form.SuspendLayout()
        $form.AutoScaleMode = [Windows.Forms.AutoScaleMode]::None
        $form.MinimumSize = [Drawing.Size]::Empty
        $savedAnchors = @{}
        foreach ($ctrl in @($form.Controls)) { $savedAnchors[$ctrl] = $ctrl.Anchor; $ctrl.Anchor = 'Top, Left' }
        $form.ClientSize = New-Object Drawing.Size([int][Math]::Round(920 * $dpiScale), [int][Math]::Round(640 * $dpiScale))
        foreach ($ctrl in @($form.Controls)) {
            $ctrl.SetBounds(
                [int][Math]::Round($ctrl.Left * $dpiScale),
                [int][Math]::Round($ctrl.Top * $dpiScale),
                [int][Math]::Round($ctrl.Width * $dpiScale),
                [int][Math]::Round($ctrl.Height * $dpiScale)
            )
            $ctrl.Anchor = $savedAnchors[$ctrl]
        }
        $tw = [int][Math]::Min(($wa.Width - 40), $form.ClientSize.Width)
        $th = [int][Math]::Min(($wa.Height - 48), $form.ClientSize.Height)
        $form.MinimumSize = New-Object Drawing.Size([Math]::Min($tw, [int][Math]::Round(800 * $dpiScale)), [Math]::Min($th, [int][Math]::Round(540 * $dpiScale)))
        if ($form.ClientSize.Width -ne $tw -or $form.ClientSize.Height -ne $th) { $form.ClientSize = New-Object Drawing.Size($tw, $th) }
        $form.ResumeLayout($true)
    }
}.GetNewClosure())

& $refreshList 0
if ($PassThru) {
    return [pscustomobject]@{
        Form = $form
        Commands = $commands
        SearchBox = $searchBox
        ListBox = $list
        NameBox = $name
        PromptBox = $prompt
        ShortcutBox = $shortcut
        RecordBtn = $recordBtn
        DuplicateBtn = $duplicate
        TemplateBox = $templateBox
        AddTemplateBtn = $addTemplateBtn
        SaveBtn = $save
        StatusLabel = $status
        WarningLabel = $shortcutWarn
        OutputBox = $outBox
        StyleBox = $styleBox
        LangBox = $langBox
        AutoCopyBox = $autoCopyChk
        UseNotionBox = $useNotionChk
        NotionModeBox = $notionModeBox
        NotionLimitBox = $notionLimitBox
    }
}
[void]$form.ShowDialog()