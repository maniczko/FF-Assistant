#requires -Version 5.1
# FF-206: Windows Media Foundation (WinRT) MP4/M4A/MP3 to 16kHz Mono PCM WAV extractor.

[CmdletBinding()]
param(
    [string]$InputPath = '',
    [string]$OutputPath = '',
    [switch]$SelfTest,
    [switch]$Json
)

$ErrorActionPreference = 'Stop'

if ($SelfTest) {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $hasTranscoder = $false
    try {
        [void][Windows.Media.Transcoding.MediaTranscoder, Windows.Media.Transcoding, ContentType=WindowsRuntime]
        $hasTranscoder = $true
    } catch {
        $hasTranscoder = $false
    }
    $out = [pscustomobject]@{
        mode = 'self_test'
        wmfTranscoderAvailable = $hasTranscoder
    }
    if ($Json) { $out | ConvertTo-Json -Compress } else { $out | Format-List }
    exit 0
}

if ([string]::IsNullOrWhiteSpace($InputPath) -or [string]::IsNullOrWhiteSpace($OutputPath)) {
    throw 'InputPath and OutputPath are required unless -SelfTest is set.'
}
if (-not (Test-Path $InputPath)) {
    throw "Input media not found: $InputPath"
}

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]
$asTaskProgress = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncActionWithProgress`1'
})[0]

function Await-WinRtOp {
    param($WinRtTask, [Type]$ResultType)
    $netTask = $asTaskGeneric.MakeGenericMethod($ResultType).Invoke($null, @($WinRtTask))
    $netTask.Wait(-1) | Out-Null
    return $netTask.Result
}

[void][Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
[void][Windows.Media.MediaProperties.MediaEncodingProfile, Windows.Media.MediaProperties, ContentType=WindowsRuntime]
[void][Windows.Media.MediaProperties.AudioEncodingProperties, Windows.Media.MediaProperties, ContentType=WindowsRuntime]
[void][Windows.Media.Transcoding.MediaTranscoder, Windows.Media.Transcoding, ContentType=WindowsRuntime]

$absIn = (Resolve-Path $InputPath).Path
$absOut = [System.IO.Path]::GetFullPath($OutputPath)
$outDir = [System.IO.Path]::GetDirectoryName($absOut)
if (-not [System.IO.Directory]::Exists($outDir)) {
    [void][System.IO.Directory]::CreateDirectory($outDir)
}
if (-not [System.IO.File]::Exists($absOut)) {
    [void][System.IO.File]::WriteAllBytes($absOut, [byte[]]@())
}

$srcFile = Await-WinRtOp ([Windows.Storage.StorageFile]::GetFileFromPathAsync($absIn)) ([Windows.Storage.StorageFile])
$dstFile = Await-WinRtOp ([Windows.Storage.StorageFile]::GetFileFromPathAsync($absOut)) ([Windows.Storage.StorageFile])

$profile = New-Object Windows.Media.MediaProperties.MediaEncodingProfile
$audioProps = [Windows.Media.MediaProperties.AudioEncodingProperties]::CreatePcm(16000, 1, 16)
$profile.Audio = $audioProps
$profile.Container = New-Object Windows.Media.MediaProperties.ContainerEncodingProperties
$profile.Container.Subtype = 'WAVE'

$transcoder = New-Object Windows.Media.Transcoding.MediaTranscoder
$prep = Await-WinRtOp ($transcoder.PrepareFileTranscodeAsync($srcFile, $dstFile, $profile)) ([Windows.Media.Transcoding.PrepareTranscodeResult])
if (-not $prep.CanTranscode) {
    throw ("WMF_TRANSCODE_UNSUPPORTED:" + [string]$prep.FailureReason)
}
$op = $prep.TranscodeAsync()
$transcodeTask = $asTaskProgress.MakeGenericMethod([double]).Invoke($null, @($op))
$transcodeTask.Wait(-1) | Out-Null
if ($transcodeTask.Status -ne [System.Threading.Tasks.TaskStatus]::RanToCompletion) {
    throw ("WMF_TRANSCODE_FAILED:" + [string]$transcodeTask.Status)
}

$res = [pscustomobject]@{
    ok = $true
    outputPath = $absOut
    sizeBytes = (Get-Item $absOut).Length
}
if ($Json) { $res | ConvertTo-Json -Compress } else { $res | Format-List }
