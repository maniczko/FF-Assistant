#requires -version 5.1
function Get-DefaultFirefliesCommands {
    @(
        [pscustomobject]@{Id='pl';Name='Popraw tekst';Prompt='Popraw tekst po polsku. Zachowaj znaczenie, nazwy, daty i liczby. Nie dodawaj faktów. Zwróć wyłącznie gotowy tekst.';Shortcut='';Enabled=$true},
        [pscustomobject]@{Id='fr';Name='Francuski';Prompt='Popraw tekst dyktowania i przetłumacz go na naturalny francuski. Zachowaj znaczenie, nazwy, daty i liczby. Nie dodawaj faktów. Zwróć wyłącznie gotowy tekst.';Shortcut='';Enabled=$true},
        [pscustomobject]@{Id='en';Name='Angielski biznesowy';Prompt='Popraw tekst dyktowania i przetłumacz go na naturalny angielski biznesowy. Zachowaj znaczenie, nazwy, daty i liczby. Nie dodawaj faktów. Zwróć wyłącznie gotowy tekst.';Shortcut='';Enabled=$true},
        [pscustomobject]@{Id='mail';Name='Wiadomość biznesowa';Prompt='Przygotuj czytelną wiadomość biznesową na podstawie tekstu. Nie wymyślaj adresata, zobowiązań ani faktów. Zwróć wyłącznie gotowy tekst.';Shortcut='';Enabled=$true}
    )
}
function Assert-FirefliesCommands {
    param([object[]]$Commands)
    if ($null -eq $Commands -or $Commands.Count -eq 0 -or $Commands.Count -gt 100) { throw 'Nieprawidłowa liczba poleceń.' }
    $ids=@{}; $shortcuts=@{}
    foreach($c in $Commands) {
        if ([string]$c.Id -notmatch '^[a-zA-Z0-9_-]{1,40}$' -or $ids.ContainsKey(([string]$c.Id).ToLowerInvariant())) { throw 'Identyfikatory poleceń muszą być unikalne.' }
        $ids[([string]$c.Id).ToLowerInvariant()]=$true
        if ([string]::IsNullOrWhiteSpace([string]$c.Name) -or ([string]$c.Name).Length -gt 80) { throw 'Nazwa polecenia jest pusta lub zbyt długa.' }
        if ([string]::IsNullOrWhiteSpace([string]$c.Prompt) -or ([string]$c.Prompt).Length -gt 12000) { throw 'Instrukcja polecenia jest pusta lub zbyt długa.' }
        if ($c.Enabled -isnot [bool]) { throw 'Nieprawidłowy status polecenia.' }
        $shortcut = ([string]$c.Shortcut).Trim()
        if ($shortcut -and $shortcut -notmatch '^Ctrl\+Alt\+(Shift\+)?(F([1-9]|1[0-9]|2[0-4])|[A-Z0-9])$') { throw 'Nieprawidłowy format skrótu.' }
        if ($c.Enabled -and $shortcut) {
            $key=$shortcut.ToUpperInvariant()
            if ($shortcuts.ContainsKey($key)) { throw 'Powtórzony skrót w konfiguracji.' }
            $shortcuts[$key]=$true
        }
    }
    return $true
}
function Save-FirefliesCommands {
    param([Parameter(Mandatory=$true)][string]$Path,[Parameter(Mandatory=$true)][object[]]$Commands)
    [void](Assert-FirefliesCommands $Commands)
    $directory=[IO.Path]::GetDirectoryName($Path)
    if (![IO.Directory]::Exists($directory)) { [void][IO.Directory]::CreateDirectory($directory) }
    $json=ConvertTo-Json -InputObject @($Commands) -Depth 5
    $tmp=Join-Path $directory ('.commands-'+[guid]::NewGuid().ToString('N')+'.tmp')
    $backup=$null
    try {
        [IO.File]::WriteAllText($tmp,$json,(New-Object Text.UTF8Encoding($true)))
        if ([IO.File]::Exists($Path)) {
            $backup=Join-Path $directory ('commands-'+[guid]::NewGuid().ToString('N')+'.bak')
            [IO.File]::Replace($tmp,$Path,$backup)
        } else { [IO.File]::Move($tmp,$Path) }
    } finally { if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) } }
}
function Read-FirefliesCommands {
    param([Parameter(Mandatory=$true)][string]$Path)
    if (![IO.File]::Exists($Path)) { return @(Get-DefaultFirefliesCommands) }
    $parsed=ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($Path,[Text.Encoding]::UTF8))
    $commands=@($parsed | ForEach-Object { $_ })
    [void](Assert-FirefliesCommands $commands)
    return $commands
}
