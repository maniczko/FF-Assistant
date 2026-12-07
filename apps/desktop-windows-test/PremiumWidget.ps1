#requires -Version 5.1
# Window placement only: no answer, transcription, or credentials are persisted.
function global:Get-FfWidgetLocation {
 param([Windows.Forms.Form]$Popup,[switch]$Desktop)
 $folder=if ($Desktop) {'FfAssistant-P0'} else {'FfAssistant-Preview'}
 $path=Join-Path (Join-Path $env:LOCALAPPDATA $folder) 'widget-position.json'
 $r=$null
 try { if(Test-Path -LiteralPath $path) { $v=Get-Content -LiteralPath $path -Raw | ConvertFrom-Json; $r=New-Object Drawing.Rectangle([int]$v.x,[int]$v.y,$Popup.Width,$Popup.Height) } } catch {}
 if($null -eq $r){$wa=[Windows.Forms.Screen]::PrimaryScreen.WorkingArea;return New-Object Drawing.Point(($wa.Right-$Popup.Width-16),($wa.Bottom-$Popup.Height-16))}
 $screen=[Windows.Forms.Screen]::FromRectangle($r);$wa=$screen.WorkingArea
 $x=[Math]::Max($wa.Left,[Math]::Min($r.X,$wa.Right-$Popup.Width));$y=[Math]::Max($wa.Top,[Math]::Min($r.Y,$wa.Bottom-$Popup.Height))
 return New-Object Drawing.Point($x,$y)
}
function global:Save-FfWidgetLocation {
 param([Windows.Forms.Form]$Popup,[switch]$Desktop)
 $profile=if ($Desktop) {'FfAssistant-P0'} else {'FfAssistant-Preview'}
 try { $folder=Join-Path $env:LOCALAPPDATA $profile;[void](New-Item -ItemType Directory -Path $folder -Force);$data=@{x=$Popup.Left;y=$Popup.Top}|ConvertTo-Json -Compress;[IO.File]::WriteAllText((Join-Path $folder 'widget-position.json'),$data,[Text.UTF8Encoding]::new($false)) } catch {}
}
