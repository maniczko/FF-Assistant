#requires -version 5.1
# Standalone configuration editor; it does not register shortcuts or call the API.
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
. (Join-Path $PSScriptRoot 'Commands.ps1')
[Windows.Forms.Application]::EnableVisualStyles()
$configPath=Join-Path (Join-Path $env:LOCALAPPDATA 'FirefliesGPT-v4') 'commands.json'
try { $commands=New-Object Collections.ArrayList; foreach($c in @(Read-FirefliesCommands $configPath)){[void]$commands.Add($c)} }
catch { [Windows.Forms.MessageBox]::Show('Nie można odczytać konfiguracji. Nie wprowadzono żadnych zmian.','Fireflies GPT')|Out-Null; exit 1 }
$form=New-Object Windows.Forms.Form
$form.Text='Fireflies GPT — polecenia';$form.StartPosition='CenterScreen';$form.ClientSize=New-Object Drawing.Size(780,520);$form.MinimumSize=New-Object Drawing.Size(780,520);$form.BackColor=[Drawing.Color]::FromArgb(27,26,35);$form.ForeColor=[Drawing.Color]::White;$form.Font=New-Object Drawing.Font('Segoe UI',10);$form.KeyPreview=$true
$title=New-Object Windows.Forms.Label;$title.Text='Twoje polecenia';$title.SetBounds(20,16,400,30);$title.Font=New-Object Drawing.Font('Segoe UI',14,[Drawing.FontStyle]::Bold);$title.ForeColor=[Drawing.Color]::FromArgb(197,168,255)
$list=New-Object Windows.Forms.ListBox;$list.SetBounds(20,55,220,360);$list.BackColor=[Drawing.Color]::FromArgb(39,38,51);$list.ForeColor=[Drawing.Color]::White;$list.Anchor='Top, Bottom, Left'
$nameLabel=New-Object Windows.Forms.Label;$nameLabel.Text='Nazwa';$nameLabel.SetBounds(260,55,200,24)
$name=New-Object Windows.Forms.TextBox;$name.SetBounds(260,80,490,28);$name.Anchor='Top, Left, Right'
$promptLabel=New-Object Windows.Forms.Label;$promptLabel.Text='Instrukcja dla GPT';$promptLabel.SetBounds(260,120,300,24)
$prompt=New-Object Windows.Forms.TextBox;$prompt.SetBounds(260,145,490,175);$prompt.Multiline=$true;$prompt.ScrollBars='Vertical';$prompt.AcceptsReturn=$true;$prompt.Anchor='Top, Left, Right'
$shortcutLabel=New-Object Windows.Forms.Label;$shortcutLabel.Text='Skrót (np. Ctrl+Alt+F12)';$shortcutLabel.SetBounds(260,334,300,24)
$shortcut=New-Object Windows.Forms.TextBox;$shortcut.SetBounds(260,360,245,28)
$enabled=New-Object Windows.Forms.CheckBox;$enabled.Text='Polecenie włączone';$enabled.SetBounds(260,398,240,26)
$status=New-Object Windows.Forms.Label;$status.Text='Skróty zapisane tutaj nie są jeszcze rejestrowane.';$status.SetBounds(260,435,490,44);$status.ForeColor=[Drawing.Color]::Silver;$status.Anchor='Left, Right, Bottom'
$add=New-Object Windows.Forms.Button;$add.Text='Dodaj';$add.SetBounds(20,430,100,36);$add.Anchor='Left, Bottom'
$remove=New-Object Windows.Forms.Button;$remove.Text='Usuń';$remove.SetBounds(140,430,100,36);$remove.Anchor='Left, Bottom'
$save=New-Object Windows.Forms.Button;$save.Text='Zapisz';$save.SetBounds(640,470,110,36);$save.Anchor='Right, Bottom';$save.BackColor=[Drawing.Color]::FromArgb(112,79,193);$save.ForeColor=[Drawing.Color]::White;$save.FlatStyle='Flat'
foreach($control in @($name,$prompt,$shortcut)){$control.BackColor=[Drawing.Color]::FromArgb(48,46,61);$control.ForeColor=[Drawing.Color]::White;$control.BorderStyle='FixedSingle'}
$script:updating=$false;$script:current=-1
function Save-Fields { if($script:current -ge 0 -and $script:current -lt $commands.Count){$c=$commands[$script:current];$c.Name=$name.Text;$c.Prompt=$prompt.Text;$c.Shortcut=$shortcut.Text.Trim();$c.Enabled=$enabled.Checked} }
function Refresh-List([int]$selected) {
    $script:updating=$true
    $list.Items.Clear();foreach($c in $commands){[void]$list.Items.Add([string]$c.Name)}
    $script:updating=$false
    if($selected -ge 0 -and $selected -lt $commands.Count){$list.SelectedIndex=$selected}
}
$list.Add_SelectedIndexChanged({
    if($script:updating){return}; Save-Fields
    $script:current=$list.SelectedIndex
    if($script:current -ge 0){$c=$commands[$script:current];$name.Text=$c.Name;$prompt.Text=$c.Prompt;$shortcut.Text=$c.Shortcut;$enabled.Checked=$c.Enabled}
})
$add.Add_Click({Save-Fields;[void]$commands.Add([pscustomobject]@{Id=('custom_'+[guid]::NewGuid().ToString('N'));Name='Nowe polecenie';Prompt='';Shortcut='';Enabled=$true});$script:current=-1;Refresh-List ($commands.Count-1)})
$remove.Add_Click({if($script:current -lt 0){return};if($commands.Count -le 1){[Windows.Forms.MessageBox]::Show('Pozostaw co najmniej jedno polecenie.','Fireflies GPT')|Out-Null;return};$index=$script:current;$commands.RemoveAt($index);$script:current=-1;Refresh-List ([Math]::Min($index,$commands.Count-1))})
$save.Add_Click({try{Save-Fields;Save-FirefliesCommands -Path $configPath -Commands @($commands.ToArray());$status.Text='Zapisano. Skróty nie są jeszcze rejestrowane.'}catch{[Windows.Forms.MessageBox]::Show($_.Exception.Message,'Nie zapisano konfiguracji','OK','Warning')|Out-Null}})
$form.Add_KeyDown({if($_.KeyCode -eq [Windows.Forms.Keys]::Escape){$form.Close()}})
foreach($control in @($title,$list,$nameLabel,$name,$promptLabel,$prompt,$shortcutLabel,$shortcut,$enabled,$status,$add,$remove,$save)){$form.Controls.Add($control)}
Refresh-List 0
[void]$form.ShowDialog()
