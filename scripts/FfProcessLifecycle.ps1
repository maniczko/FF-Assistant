#requires -Version 5.1
# Process lifecycle, Windows Job Object child cleanup, DPAPI Coach handoff protection,
# crashed audio ducking ledger recovery, and user UI consent persistence.
# Pure 7-bit ASCII for Windows PowerShell 5.1 encoding safety.

$script:FfJobManagerCs = @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class FfChildJobManager {
    private static IntPtr _jobHandle = IntPtr.Zero;
    private static readonly object _sync = new object();
    [StructLayout(LayoutKind.Sequential)] private struct JOBOBJECT_BASIC_LIMIT_INFORMATION { public long PerProcessUserTimeLimit; public long PerJobUserTimeLimit; public uint LimitFlags; public UIntPtr MinimumWorkingSetSize; public UIntPtr MaximumWorkingSetSize; public uint ActiveProcessLimit; public UIntPtr Affinity; public uint PriorityClass; public uint SchedulingClass; }
    [StructLayout(LayoutKind.Sequential)] private struct IO_COUNTERS { public ulong ReadOperationCount; public ulong WriteOperationCount; public ulong OtherOperationCount; public ulong ReadTransferCount; public ulong WriteTransferCount; public ulong OtherTransferCount; }
    [StructLayout(LayoutKind.Sequential)] private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION { public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation; public IO_COUNTERS IoInfo; public UIntPtr ProcessMemoryLimit; public UIntPtr JobMemoryLimit; public UIntPtr PeakProcessMemoryUsed; public UIntPtr PeakJobMemoryUsed; }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool SetInformationJobObject(IntPtr hJob, int infoType, IntPtr lpJobObjectInfo, uint cbJobObjectInfoLength);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);
    private static IntPtr EnsureJob() {
        lock (_sync) {
            if (_jobHandle != IntPtr.Zero) return _jobHandle;
            IntPtr h = CreateJobObject(IntPtr.Zero, null);
            if (h == IntPtr.Zero) return IntPtr.Zero;
            var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            info.BasicLimitInformation.LimitFlags = 0x00002800;
            int len = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            IntPtr ptr = Marshal.AllocHGlobal(len);
            try { Marshal.StructureToPtr(info, ptr, false); if (!SetInformationJobObject(h, 9, ptr, (uint)len)) return IntPtr.Zero; }
            finally { Marshal.FreeHGlobal(ptr); }
            _jobHandle = h; return _jobHandle;
        }
    }
    public static bool Attach(Process proc) {
        if (proc == null) return false;
        try { if (proc.HasExited) return false; IntPtr j = EnsureJob(); return j != IntPtr.Zero && AssignProcessToJobObject(j, proc.Handle); } catch { return false; }
    }
}
'@

function global:Initialize-FfChildJobManagerType {
    if ('FfChildJobManager' -as [type]) { return $true }
    $loadedFromCache = $false
    if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
        try {
            $cacheDir = Join-Path (Get-FfProfileBaseDir) 'cache'
            $sha = [System.Security.Cryptography.SHA256]::Create()
            try {
                $hashBytes = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($script:FfJobManagerCs))
            } finally { $sha.Dispose() }
            $hashHex = ([BitConverter]::ToString($hashBytes)).Replace('-', '').ToLowerInvariant().Substring(0, 16)
            $dllPath = Join-Path $cacheDir ('ff-jobmgr-' + $hashHex + '.dll')
            if ([IO.File]::Exists($dllPath)) {
                $fi = New-Object IO.FileInfo($dllPath)
                if (($fi.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) {
                    [void][System.Reflection.Assembly]::LoadFrom($dllPath)
                    $loadedFromCache = ($null -ne ('FfChildJobManager' -as [type]))
                }
            } else {
                if (-not [IO.Directory]::Exists($cacheDir)) { [void][IO.Directory]::CreateDirectory($cacheDir) }
                $tmpDll = $dllPath + '.' + $PID + '.tmp.dll'
                try {
                    Add-Type -TypeDefinition $script:FfJobManagerCs -OutputAssembly $tmpDll -OutputType Library -ErrorAction Stop
                    if (-not [IO.File]::Exists($dllPath)) {
                        try { [IO.File]::Move($tmpDll, $dllPath) } catch {}
                    }
                    if ([IO.File]::Exists($dllPath)) {
                        $fi2 = New-Object IO.FileInfo($dllPath)
                        if (($fi2.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) {
                            [void][System.Reflection.Assembly]::LoadFrom($dllPath)
                            $loadedFromCache = ($null -ne ('FfChildJobManager' -as [type]))
                        }
                    }
                } finally {
                    if ([IO.File]::Exists($tmpDll)) { try { [IO.File]::Delete($tmpDll) } catch {} }
                }
            }
        } catch {
            $loadedFromCache = $false
        }
    }
    if ($loadedFromCache -or ('FfChildJobManager' -as [type])) { return $true }
    Add-Type -TypeDefinition $script:FfJobManagerCs -ErrorAction Stop
    return ($null -ne ('FfChildJobManager' -as [type]))
}

function global:Register-FfChildProcessInJob {
    param($Process)
    if ($null -eq $Process) { return $false }
    try {
        if (-not ('FfChildJobManager' -as [type])) {
            [void](Initialize-FfChildJobManagerType)
        }
        return [FfChildJobManager]::Attach($Process)
    } catch { return $false }
}

function global:Get-FfProfileBaseDir {
    param([string]$ProfileDirName = 'FfAssistant-P0')
    $base = if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
        $env:LOCALAPPDATA
    } else {
        [IO.Path]::GetTempPath()
    }
    return (Join-Path $base $ProfileDirName)
}

function global:Remove-FfSensitiveFileWithZeroFill {
    param([string]$LiteralPath)
    if ([string]::IsNullOrWhiteSpace($LiteralPath) -or -not [IO.File]::Exists($LiteralPath)) { return $false }
    try {
        $len = (Get-Item -LiteralPath $LiteralPath -ErrorAction Stop).Length
        if ($len -gt 0) {
            $wipeLen = [int][Math]::Min(524288, $len)
            [IO.File]::WriteAllBytes($LiteralPath, (New-Object byte[] $wipeLen))
        }
    } catch {}
    try { [IO.File]::Delete($LiteralPath) } catch {}
    return (-not [IO.File]::Exists($LiteralPath))
}

function global:Clear-FfCoachPendingHandoff {
    param([string]$ProfileRoot = (Get-FfProfileBaseDir))
    $coachDir = Join-Path $ProfileRoot 'Coach'
    if (-not [IO.Directory]::Exists($coachDir)) { return $false }
    $removed = $false
    foreach ($fileName in @('pending-handoff.json', 'pending-handoff.dpapi')) {
        $p = Join-Path $coachDir $fileName
        if (Remove-FfSensitiveFileWithZeroFill -LiteralPath $p) { $removed = $true }
    }
    return $removed
}

function global:Protect-FfCoachPendingHandoff {
    param(
        [Parameter(Mandatory=$true)][string]$HandoffBase64,
        [string]$ProfileRoot = (Get-FfProfileBaseDir)
    )
    Add-Type -AssemblyName System.Security -ErrorAction SilentlyContinue
    $coachDir = Join-Path $ProfileRoot 'Coach'
    if (-not [IO.Directory]::Exists($coachDir)) { [void][IO.Directory]::CreateDirectory($coachDir) }
    [void](Remove-FfSensitiveFileWithZeroFill -LiteralPath (Join-Path $coachDir 'pending-handoff.json'))
    $plainBytes = [Convert]::FromBase64String($HandoffBase64)
    try {
        $cipher = [System.Security.Cryptography.ProtectedData]::Protect(
            $plainBytes,
            $null,
            [System.Security.Cryptography.DataProtectionScope]::CurrentUser
        )
        $target = Join-Path $coachDir 'pending-handoff.dpapi'
        $tmp = $target + '.' + $PID + '.tmp'
        [IO.File]::WriteAllBytes($tmp, $cipher)
        if ([IO.File]::Exists($target)) { [IO.File]::Delete($target) }
        [IO.File]::Move($tmp, $target)
        return $target
    } finally {
        if ($null -ne $plainBytes -and $plainBytes.Length -gt 0) {
            [Array]::Clear($plainBytes, 0, $plainBytes.Length)
        }
    }
}

function global:Unprotect-FfCoachPendingHandoff {
    param(
        [string]$ProfileRoot = (Get-FfProfileBaseDir),
        [switch]$Consume
    )
    Add-Type -AssemblyName System.Security -ErrorAction SilentlyContinue
    $coachDir = Join-Path $ProfileRoot 'Coach'
    $dpapiPath = Join-Path $coachDir 'pending-handoff.dpapi'
    $legacyJsonPath = Join-Path $coachDir 'pending-handoff.json'
    if ([IO.File]::Exists($dpapiPath)) {
        $plainBytes = $null
        try {
            $cipher = [IO.File]::ReadAllBytes($dpapiPath)
            if ($null -eq $cipher -or $cipher.Length -lt 16) { return '' }
            $plainBytes = [System.Security.Cryptography.ProtectedData]::Unprotect(
                $cipher,
                $null,
                [System.Security.Cryptography.DataProtectionScope]::CurrentUser
            )
            return [Text.Encoding]::UTF8.GetString($plainBytes)
        } catch {
            return ''
        } finally {
            if ($null -ne $plainBytes -and $plainBytes.Length -gt 0) {
                [Array]::Clear($plainBytes, 0, $plainBytes.Length)
            }
            if ($Consume) { [void](Remove-FfSensitiveFileWithZeroFill -LiteralPath $dpapiPath) }
        }
    }
    if ([IO.File]::Exists($legacyJsonPath)) {
        try {
            return [IO.File]::ReadAllText($legacyJsonPath, [Text.Encoding]::UTF8)
        } catch {
            return ''
        } finally {
            [void](Remove-FfSensitiveFileWithZeroFill -LiteralPath $legacyJsonPath)
        }
    }
    return ''
}

function global:Invoke-FfPendingAudioDuckCleanup {
    param(
        [Parameter(Mandatory=$true)][string]$Root,
        [string]$ProfileRoot = (Get-FfProfileBaseDir),
        [switch]$Synchronous
    )
    $ledgerPath = Join-Path $ProfileRoot 'audio-duck-restore.json'
    if (-not [IO.File]::Exists($ledgerPath)) { return $false }
    $playerScript = Join-Path $Root 'scripts\Invoke-FfAudioPlayer.ps1'
    if (-not [IO.File]::Exists($playerScript)) { return $false }
    try {
        $psi = New-Object Diagnostics.ProcessStartInfo
        $psi.FileName = 'powershell.exe'
        $psi.Arguments = ('-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $playerScript + '" -RestoreDuckOnly')
        $psi.UseShellExecute = $false
        $psi.CreateNoWindow = $true
        $proc = [Diagnostics.Process]::Start($psi)
        if ($Synchronous -and $null -ne $proc) {
            [void]$proc.WaitForExit(2000)
            $proc.Dispose()
        }
        return $true
    } catch {
        return $false
    }
}

function global:Get-FfUiPreferencesPath {
    param([string]$ProfileRoot = (Get-FfProfileBaseDir))
    return (Join-Path $ProfileRoot 'ui-preferences.json')
}

function global:Read-FfUiPreferences {
    param([string]$ProfileRoot = (Get-FfProfileBaseDir))
    $p = Get-FfUiPreferencesPath -ProfileRoot $ProfileRoot
    $defaults = [pscustomobject]@{ FastModeConsented = $null; SelfSpeaker = ''; UpdatedAtUtc = '' }
    if (-not [IO.File]::Exists($p)) { return $defaults }
    try {
        $raw = [IO.File]::ReadAllText($p, [Text.Encoding]::UTF8) | ConvertFrom-Json -ErrorAction Stop
        $fmc = if ($null -ne $raw -and $null -ne $raw.PSObject.Properties['FastModeConsented'] -and $null -ne $raw.FastModeConsented) {
            [bool]$raw.FastModeConsented
        } else { $null }
        $sp = if ($null -ne $raw -and $null -ne $raw.PSObject.Properties['SelfSpeaker'] -and $null -ne $raw.SelfSpeaker) {
            ([string]$raw.SelfSpeaker).Trim()
        } else { '' }
        return [pscustomobject]@{
            FastModeConsented = $fmc
            SelfSpeaker = $sp
            UpdatedAtUtc = [string]$(if ($raw.UpdatedAtUtc) { $raw.UpdatedAtUtc } else { '' })
        }
    } catch {
        return $defaults
    }
}

function global:Save-FfUiPreferences {
    param(
        [bool]$FastModeConsented,
        [string]$SelfSpeaker = '',
        [string]$ProfileRoot = (Get-FfProfileBaseDir)
    )
    $p = Get-FfUiPreferencesPath -ProfileRoot $ProfileRoot
    $dir = Split-Path -Parent $p
    if ($dir -and -not [IO.Directory]::Exists($dir)) { [void][IO.Directory]::CreateDirectory($dir) }
    $effectiveSpeaker = $SelfSpeaker.Trim()
    if (-not $effectiveSpeaker -and [IO.File]::Exists($p)) {
        try {
            $prev = Read-FfUiPreferences -ProfileRoot $ProfileRoot
            if ($prev -and $prev.SelfSpeaker) { $effectiveSpeaker = [string]$prev.SelfSpeaker }
        } catch {}
    }
    $obj = [ordered]@{
        FastModeConsented = [bool]$FastModeConsented
        SelfSpeaker = $effectiveSpeaker
        UpdatedAtUtc = [DateTime]::UtcNow.ToString('o')
    }
    $tmp = $p + '.' + $PID + '.tmp'
    [IO.File]::WriteAllText($tmp, (ConvertTo-Json -InputObject $obj -Depth 3), [Text.UTF8Encoding]::new($false))
    if ([IO.File]::Exists($p)) { [IO.File]::Delete($p) }
    [IO.File]::Move($tmp, $p)
}
