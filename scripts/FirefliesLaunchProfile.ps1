#requires -Version 5.1
# Private bridge. Storage requests accept a mode and a generated ID, never a path.
param([ValidateSet('prepare','check','seal')][string]$Storage, [guid]$RunId = [guid]::Empty)
$ErrorActionPreference = 'Stop'
$flag = '--disable-features=CalculateNativeWinOcclusion'
$accessibilityFlag = '--force-renderer-accessibility=complete'

function Assert-FfUserSession {
    $principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
    if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or [Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0) { throw 'need_user_session' }
}

function Get-FfLocalAppData { [Environment]::GetFolderPath('LocalApplicationData','DoNotVerify') }
function Get-FfDriveType($root) { [IO.DriveInfo]::new($root).DriveType }
function Get-FfAttributes($path) { [IO.File]::GetAttributes($path) }

# Walk from the drive root down; never probe through an unchecked junction.
function Assert-FfDirectory($path, [switch]$AllowMissingLeaf) {
    if ($path -notmatch '\A[A-Za-z]:\\' -or $path.Substring(2) -match '[:/]|[. ](?:\\|\z)' -or [IO.Path]::GetFullPath($path) -cne $path) { throw 'storage_unsafe' }
    $root = [IO.Path]::GetPathRoot($path)
    if ((Get-FfDriveType $root) -ne 'Fixed') { throw 'storage_unsafe' }
    $part = $root
    foreach ($component in @('') + $path.Substring($root.Length).Split('\')) {
        if ($component) { $part = [IO.Path]::Combine($part, $component) }
        try { $attr = Get-FfAttributes $part } catch [IO.FileNotFoundException] {
            if ($AllowMissingLeaf -and $part -ceq $path) { return $false }; throw
        } catch [IO.DirectoryNotFoundException] {
            if ($AllowMissingLeaf -and $part -ceq $path) { return $false }; throw
        }
        if (!($attr -band [IO.FileAttributes]::Directory) -or ($attr -band [IO.FileAttributes]::ReparsePoint)) { throw 'storage_unsafe' }
    }
    return $true
}

function Assert-FfStoreOwner($path, $trusted) {
    $acl = [IO.Directory]::GetAccessControl($path)
    $descriptor = [Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(),0)
    if ($null -eq $descriptor.DiscretionaryAcl -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trusted) { throw 'storage_unsafe' }
    $write = [Security.AccessControl.FileSystemRights]'Write, Delete, DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership'
    foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
        if ($rule.AccessControlType -eq 'Allow' -and ($rule.FileSystemRights -band $write) -and
            $rule.IdentityReference.Value -notin ($trusted + 'S-1-3-0')) { throw 'storage_unsafe' }
    }
}

function Invoke-FfStorage($action, [guid]$id) {
    if ($env:FF_CAPTURE_JOURNAL_DIR) { throw 'journal_override' }
    $local = $env:LOCALAPPDATA
    if (!$local -or $local -ine (Get-FfLocalAppData)) { throw 'storage_unsafe' }
    [void](Assert-FfDirectory $local)
    $trusted = @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value,'S-1-5-18','S-1-5-32-544')
    Assert-FfStoreOwner $local $trusted
    $dir = [IO.Path]::Combine($local,'FfAssistant-P0')
    if (!(Assert-FfDirectory $dir -AllowMissingLeaf:($action -eq 'prepare'))) {
        [void][IO.Directory]::CreateDirectory($dir)
        [void](Assert-FfDirectory $dir)
    }
    Assert-FfStoreOwner $dir $trusted
    if ($id -ne [guid]::Empty) {
        $run = [IO.Path]::Combine($dir,'ff011-run-' + $id.ToString('D'))
        [void](Assert-FfDirectory $run)
        Assert-FfStoreOwner $run $trusted
        if ($action -eq 'seal') {
            $acl = [Security.AccessControl.DirectorySecurity]::new()
            $acl.SetAccessRuleProtection($true,$false)
            foreach ($sid in $trusted) {
                $rule = [Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($sid),'FullControl','ContainerInherit, ObjectInherit','None','Allow')
                $acl.AddAccessRule($rule)
            }
            [IO.Directory]::SetAccessControl($run,$acl)
        }
        $actual = [IO.Directory]::GetAccessControl($run)
        if (!$actual.AreAccessRulesProtected) { throw 'storage_unsafe' }
        foreach ($rule in $actual.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
            if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $trusted) { throw 'storage_unsafe' }
        }
    }
}

if (-not ('FfWin32ProcInfo' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class FfWin32ProcInfo {
    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_BASIC_INFORMATION {
        public IntPtr Reserved1;
        public IntPtr PebBaseAddress;
        public IntPtr Reserved2_0;
        public IntPtr Reserved2_1;
        public IntPtr UniqueProcessId;
        public IntPtr InheritedFromUniqueProcessId;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct UNICODE_STRING {
        public ushort Length;
        public ushort MaximumLength;
        public IntPtr Buffer;
    }
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool QueryFullProcessImageNameW(IntPtr hProcess, int flags, StringBuilder text, ref int size);
    [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr hProcess, int cls, IntPtr buf, int len, out int retLen);
    public static int GetParentPid(int pid) {
        IntPtr h = OpenProcess(0x1000, false, pid);
        if (h == IntPtr.Zero) return 0;
        try {
            int sz = Marshal.SizeOf(typeof(PROCESS_BASIC_INFORMATION));
            IntPtr mem = Marshal.AllocHGlobal(sz);
            try {
                int ret = 0;
                if (NtQueryInformationProcess(h, 0, mem, sz, out ret) != 0) return 0;
                var pbi = (PROCESS_BASIC_INFORMATION)Marshal.PtrToStructure(mem, typeof(PROCESS_BASIC_INFORMATION));
                return pbi.InheritedFromUniqueProcessId.ToInt32();
            } finally { Marshal.FreeHGlobal(mem); }
        } finally { CloseHandle(h); }
    }
    public static string GetImagePath(int pid) {
        IntPtr h = OpenProcess(0x1000, false, pid);
        if (h == IntPtr.Zero) return "";
        try {
            var sb = new StringBuilder(1024);
            int cap = sb.Capacity;
            if (QueryFullProcessImageNameW(h, 0, sb, ref cap)) return sb.ToString(0, cap);
            return "";
        } finally { CloseHandle(h); }
    }
    public static string GetCommandLine(int pid) {
        IntPtr h = OpenProcess(0x1000, false, pid);
        if (h == IntPtr.Zero) return null;
        try {
            int ret = 0;
            NtQueryInformationProcess(h, 60, IntPtr.Zero, 0, out ret);
            if (ret <= 0 || ret > 131072) return null;
            IntPtr mem = Marshal.AllocHGlobal(ret);
            try {
                int ret2 = 0;
                if (NtQueryInformationProcess(h, 60, mem, ret, out ret2) != 0) return null;
                var us = (UNICODE_STRING)Marshal.PtrToStructure(mem, typeof(UNICODE_STRING));
                if (us.Buffer == IntPtr.Zero || us.Length == 0) return "";
                return Marshal.PtrToStringUni(us.Buffer, us.Length / 2);
            } finally { Marshal.FreeHGlobal(mem); }
        } finally { CloseHandle(h); }
    }
}
'@
}

function Get-FfSessionProcesses([int]$mainId = 0) {
    $session = [Diagnostics.Process]::GetCurrentProcess().SessionId
    $needCimFallback = $false
    $out = New-Object 'System.Collections.Generic.List[object]'
    $procs = @()
    try {
        if ($mainId -gt 0) {
            try {
                $single = [Diagnostics.Process]::GetProcessById($mainId)
                if ($null -ne $single -and $single.ProcessName -eq 'Fireflies' -and $single.SessionId -eq $session) {
                    $procs = @($single)
                } elseif ($null -ne $single) {
                    $single.Dispose()
                }
            } catch {
                $procs = @()
            }
        } else {
            $procs = @([Diagnostics.Process]::GetProcessesByName('Fireflies') | Where-Object { $_.SessionId -eq $session })
        }
        foreach ($p in $procs) {
            try {
                $pidInt = [int]$p.Id
                $exe = [FfWin32ProcInfo]::GetImagePath($pidInt)
                if ([string]::IsNullOrWhiteSpace($exe)) {
                    $needCimFallback = $true
                    break
                }
                $ppid = [FfWin32ProcInfo]::GetParentPid($pidInt)
                $created = [DateTime]::MinValue
                try { $created = $p.StartTime } catch {}
                if ($mainId -gt 0) {
                    $cmdLine = [FfWin32ProcInfo]::GetCommandLine($pidInt)
                    if ($null -eq $cmdLine) {
                        $needCimFallback = $true
                        break
                    }
                    [void]$out.Add([pscustomobject]@{
                        Name = 'Fireflies.exe'
                        ProcessId = $pidInt
                        ParentProcessId = $ppid
                        ExecutablePath = $exe
                        CreationDate = $created
                        CommandLine = $cmdLine
                    })
                } else {
                    [void]$out.Add([pscustomobject]@{
                        Name = 'Fireflies.exe'
                        ProcessId = $pidInt
                        ParentProcessId = $ppid
                        ExecutablePath = $exe
                        CreationDate = $created
                    })
                }
            } catch {
                $needCimFallback = $true
                break
            }
        }
    } finally {
        foreach ($p in $procs) { try { $p.Dispose() } catch {} }
    }
    if (-not $needCimFallback) {
        return $out.ToArray()
    }
    $filter = "Name = 'Fireflies.exe' AND SessionId = $session"
    $fields = @('Name','ProcessId','ParentProcessId','ExecutablePath','CreationDate')
    if ($mainId -gt 0) { $filter += " AND ProcessId = $mainId"; $fields += 'CommandLine' }
    Get-CimInstance -ClassName Win32_Process -Filter $filter -Property $fields -OperationTimeoutSec 5 -ErrorAction Stop
}

function Get-FfInstallRoots {
    foreach ($folder in 'ProgramFiles', 'ProgramFilesX86', 'LocalApplicationData') {
        $root = [Environment]::GetFolderPath($folder)
        if (!$root) { continue }
        if ($folder -eq 'LocalApplicationData') {
            Join-Path $root 'Programs'
            Join-Path $root 'Fireflies'
            Join-Path $root 'ai'
        } else { $root }
    }
}

function Find-FfImage($rows, $roots) {
    if ($rows.Count) {
        if (@($rows | Where-Object { !$_.ExecutablePath }).Count) { throw 'ambiguous_image' }
        $paths = @($rows | ForEach-Object { $_.ExecutablePath } | Sort-Object -Unique)
    } else {
        # Limited discovery hints, not a claim about any particular installed release.
        $paths = @(foreach ($root in $roots) {
            if ([IO.Path]::GetFileName($root) -eq 'ai') {
                $aiBestPath = ''
                $aiBestVer = $null
                foreach ($verDir in @(Get-ChildItem -LiteralPath $root -Directory -Filter 'app-*' -ErrorAction SilentlyContinue)) {
                    $p = Join-Path $verDir.FullName 'Fireflies.exe'
                    if (Test-Path -LiteralPath $p -PathType Leaf) {
                        $ver = [version]::new(0, 0, 0, 0)
                        if ($verDir.Name -match '^app-(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?$') {
                            $rev = if ($matches[4]) { [int]$matches[4] } else { 0 }
                            $ver = [version]::new([int]$matches[1], [int]$matches[2], [int]$matches[3], $rev)
                        }
                        if ($null -eq $aiBestVer -or $ver -gt $aiBestVer) {
                            $aiBestVer = $ver
                            $aiBestPath = $p
                        }
                    }
                }
                if ($aiBestPath) { $aiBestPath }
            } else {
                $dir = if ([IO.Path]::GetFileName($root) -eq 'Fireflies') { $root } else { Join-Path $root 'Fireflies' }
                $p = Join-Path $dir 'Fireflies.exe'
                if (Test-Path -LiteralPath $p -PathType Leaf) { $p }
            }
        }) | Sort-Object -Unique
    }
    if (@($paths).Count -ne 1 -or !$paths) { throw 'ambiguous_image' }
    $p = [string]@($paths)[0]
    if ($p -notmatch '^[A-Z]:\\' -or [IO.Path]::GetFullPath($p) -cne $p -or [IO.Path]::GetFileName($p) -ne 'Fireflies.exe' -or
        !@($roots | Where-Object { $p.StartsWith(($_.TrimEnd('\') + '\'), [StringComparison]::OrdinalIgnoreCase) }).Count -or
        [IO.DriveInfo]::new([IO.Path]::GetPathRoot($p)).DriveType -ne 'Fixed') { throw 'unsupported_image' }
    for ($part = $p; $part; $part = [IO.Path]::GetDirectoryName($part)) {
        if ([IO.File]::GetAttributes($part) -band [IO.FileAttributes]::ReparsePoint) { throw 'unsupported_image' }
    }
    return $p
}

function Get-FfSignedImage($path) {
    $sig = Get-AuthenticodeSignature -LiteralPath $path
    $v = [Diagnostics.FileVersionInfo]::GetVersionInfo($path)
    if ($sig.Status -ne 'Valid' -or !$sig.SignerCertificate -or $sig.SignatureType -ne 'Authenticode' -or
        $v.ProductName -notmatch '^Fireflies(?:\.ai)?(?: Desktop)?$') { throw 'untrusted_image' }
    $publisher = $sig.SignerCertificate.GetNameInfo('SimpleName', $false)
    if ([string]::IsNullOrWhiteSpace($publisher) -or $publisher -notmatch '[\p{L}\p{N}]' -or $publisher -notmatch '\A[\p{L}\p{N} .,&()''-]{1,120}\z') { throw 'publisher_unavailable' }
    return @{publisher=$publisher; version=('{0}.{1}.{2}.{3}' -f $v.FileMajorPart,$v.FileMinorPart,$v.FileBuildPart,$v.FilePrivatePart);
        hash=(Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash}
}

function Test-FfMainArguments($line, $path, $mode) {
    if (!$line -or $mode -cnotin @('candidate','control','accessibility')) { return $false }
    $image = [regex]::Escape($path)
    $exe = if ($path -match '\s') { '"' + $image + '"' } else { '(?:"' + $image + '"|' + $image + ')' }
    $arg = if ($mode -cne 'control') { '[ \t]+(?:' + [regex]::Escape($flag) + '|"' + [regex]::Escape($flag) + '")' } else { '' }
    if ($mode -ceq 'accessibility') { $arg += '[ \t]+' + [regex]::Escape($accessibilityFlag) }
    return [regex]::IsMatch($line, ('\A(?i:' + $exe + ')' + $arg + '[ \t]*\z'), [Text.RegularExpressions.RegexOptions]::CultureInvariant)
}

function Test-FfInstance($process, $path, $mode, [long]$targetId) {
    if ($process.HasExited) { return $false }
    $rows = @(Get-FfSessionProcesses)
    $main = @(Get-FfSessionProcesses $process.Id)
    if ($main.Count -ne 1 -or $main[0].ProcessId -ne $process.Id -or $main[0].Name -ne 'Fireflies.exe' -or $main[0].ExecutablePath -ne $path -or
        !(Test-FfMainArguments $main[0].CommandLine $path $mode)) { return $false }
    # UIA may report a child PID. Bind it to the same live process tree, never by basename alone.
    $byId = @{}
    foreach ($row in $rows) {
        $key = [long]$row.ProcessId
        if ($byId.ContainsKey($key) -or $row.Name -ne 'Fireflies.exe' -or $row.ExecutablePath -ne $path -or !$row.CreationDate) { return $false }
        $byId[$key] = $row
    }
    if (!$byId.ContainsKey($targetId)) { return $false }
    foreach ($row in $rows) {
        $seen = @{}; $child = $row
        while ($child.ProcessId -ne $process.Id) {
            $key = [long]$child.ParentProcessId
            $parent = $byId[$key]
            if (!$parent -or $seen.ContainsKey($key) -or $parent.CreationDate -gt $child.CreationDate) { return $false }
            $seen[$key] = $true; $child = $parent
        }
    }
    return !$process.HasExited
}

function Send-FfReply($value) {
    [Console]::Out.WriteLine((ConvertTo-Json -InputObject $value -Compress)); [Console]::Out.Flush()
}

function Invoke-FfLaunchGuide {
    $started = $null; $lock = $null
    try {
        Assert-FfUserSession
        $rows = @(Get-FfSessionProcesses); $roots = @(Get-FfInstallRoots)
        $path = Find-FfImage $rows $roots
        $lock = [IO.File]::Open($path, 'Open', 'Read', 'Read')
        $info = Get-FfSignedImage $path
        $lock.Dispose(); $lock = $null
        Send-FfReply @{status='identified'; running=($rows.Count -gt 0); publisher=$info.publisher; version=$info.version}
        $mode = [Console]::ReadLine()
        if ($mode -cnotin @('candidate','control')) { return }
        if (@(Get-FfSessionProcesses).Count) { throw 'already_running' }
        # No lock across user input or manual quit. Refuse an updated/replaced image.
        $lock = [IO.File]::Open($path, 'Open', 'Read', 'Read')
        if ((Find-FfImage @(@{ExecutablePath=$path}) $roots) -ne $path -or (Get-FfSignedImage $path).hash -cne $info.hash) { throw 'image_changed' }
        if (@(Get-FfSessionProcesses).Count) { throw 'already_running' }
        # Give the guide the locked image ONCE, on a private pipe. No path in a command, prompt or report.
        Send-FfReply @{status='approved_image'; image=$path}
        $request = [Console]::ReadLine()
        if ($request -cnotmatch '^started [1-9][0-9]{0,9}$') { return }
        $started = [Diagnostics.Process]::GetProcessById([int]$request.Substring(8))
        [void]$started.Handle
        $lock.Dispose(); $lock = $null
        # Do not follow a single-instance handoff, updater, or replacement browser process.
        Start-Sleep -Milliseconds 400
        if (!(Test-FfInstance $started $path $mode $started.Id)) { throw 'launch_unconfirmed' }
        Send-FfReply @{status='verified'; mode=$mode}
        while ($null -ne ($request = [Console]::ReadLine())) {
            if ($request -cnotmatch '^check ([1-9][0-9]{0,9})$') { return }
            $ok = Test-FfInstance $started $path $mode ([long]$request.Substring(6))
            Send-FfReply @{status=$(if ($ok) { 'same_instance' } else { 'instance_changed' })}
        }
    } catch {
        $code = [string]$_.Exception.Message
        if ($code -cnotin @('ambiguous_image','unsupported_image','untrusted_image','publisher_unavailable','need_user_session','already_running','image_changed','launch_unconfirmed')) { $code = 'profile_unavailable' }
        Send-FfReply @{status=$code}
    } finally {
        if ($lock) { $lock.Dispose() }; if ($started) { $started.Dispose() }
    }
}

if ($MyInvocation.InvocationName -ne '.') {
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    if (!$Storage) { Invoke-FfLaunchGuide }
    else {
        try { Assert-FfUserSession; Invoke-FfStorage $Storage $RunId; Send-FfReply @{status='storage_ok'} }
        catch {
            $code = [string]$_.Exception.Message
            if ($code -cnotin @('journal_override','need_user_session')) { $code = 'storage_unsafe' }
            Send-FfReply @{status=$code}
        }
    }
}
