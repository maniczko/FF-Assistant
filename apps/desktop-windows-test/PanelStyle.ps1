#requires -version 5.1
# Appearance only. Does not start recording, change clipboard or call APIs.
function Set-FirefliesPanelStyle {
 param($Form,$Title,$Mode,$Capture,$Instruction,$Editor,$Status,$Submit,$CopyAgain,$Settings)
 $bg=[Drawing.Color]::FromArgb(20,19,26)
 $surface=[Drawing.Color]::FromArgb(36,34,46)
 $field=[Drawing.Color]::FromArgb(30,29,39)
 $border=[Drawing.Color]::FromArgb(80,75,96)
 $white=[Drawing.Color]::FromArgb(244,241,251)
 $muted=[Drawing.Color]::FromArgb(180,174,193)
 $accent=[Drawing.Color]::FromArgb(126,91,221)
 $Form.AutoScaleMode=[Windows.Forms.AutoScaleMode]::Dpi
 $Form.ClientSize=New-Object Drawing.Size(700,540)
 $Form.MinimumSize=New-Object Drawing.Size(700,540)
 $Form.BackColor=$bg;$Form.ForeColor=$white;$Form.Font=New-Object Drawing.Font('Segoe UI',10)
 $Title.Text='Fireflies GPT';$Title.SetBounds(24,18,390,30);$Title.ForeColor=$white;$Title.Font=New-Object Drawing.Font('Segoe UI Semibold',14)
 $badge=New-Object Windows.Forms.Label
 $badge.Text='TRYB TESTOWY';$badge.SetBounds(535,23,135,23);$badge.Anchor='Top, Right';$badge.TextAlign='MiddleCenter';$badge.BackColor=[Drawing.Color]::FromArgb(53,43,75);$badge.ForeColor=[Drawing.Color]::FromArgb(215,195,255);$badge.Font=New-Object Drawing.Font('Segoe UI Semibold',8)
 $Form.Controls.Add($badge)
 $Mode.SetBounds(24,65,365,32);$Mode.BackColor=$surface;$Mode.ForeColor=$white;$Mode.FlatStyle='Flat'
 $Capture.Text='Pobierz transkrypcję';$Capture.SetBounds(405,62,265,38);$Capture.Anchor='Top, Right'
 $Instruction.Text='Sprawdź nagranie i pozostaw tylko tekst do przetworzenia.';$Instruction.SetBounds(24,116,646,27);$Instruction.Anchor='Top, Left, Right';$Instruction.ForeColor=$muted;$Instruction.Font=New-Object Drawing.Font('Segoe UI',9)
 $Editor.SetBounds(24,150,646,244);$Editor.Anchor='Top, Bottom, Left, Right';$Editor.BackColor=$field;$Editor.ForeColor=$white;$Editor.BorderStyle='FixedSingle';$Editor.Font=New-Object Drawing.Font('Segoe UI',10.5)
 $Status.SetBounds(24,409,646,44);$Status.Anchor='Bottom, Left, Right';$Status.ForeColor=$muted;$Status.Font=New-Object Drawing.Font('Segoe UI',9)
 $Submit.Text='Przetwórz tekst';$Submit.SetBounds(24,472,230,42);$Submit.Anchor='Bottom, Left'
 $CopyAgain.Text='Kopiuj ponownie';$CopyAgain.SetBounds(266,472,190,42);$CopyAgain.Anchor='Bottom, Left'
 $Settings.Text='Polecenia';$Settings.SetBounds(480,472,190,42);$Settings.Anchor='Bottom, Right'
 foreach($button in @($Capture,$Submit,$CopyAgain,$Settings)){
  $button.FlatStyle='Flat';$button.UseVisualStyleBackColor=$false;$button.FlatAppearance.BorderSize=1;$button.FlatAppearance.BorderColor=$border;$button.BackColor=$surface;$button.ForeColor=$white;$button.Font=New-Object Drawing.Font('Segoe UI Semibold',9);$button.Cursor=[Windows.Forms.Cursors]::Hand
 }
 $Submit.BackColor=$accent;$Submit.FlatAppearance.BorderColor=$accent
 $Capture.FlatAppearance.MouseOverBackColor=[Drawing.Color]::FromArgb(58,51,75)
 $CopyAgain.FlatAppearance.MouseOverBackColor=[Drawing.Color]::FromArgb(58,51,75)
 $Settings.FlatAppearance.MouseOverBackColor=[Drawing.Color]::FromArgb(58,51,75)
}
