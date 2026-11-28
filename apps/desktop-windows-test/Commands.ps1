#requires -version 5.1
function global:ConvertTo-NormalizedFirefliesCommand {
    param([Parameter(Mandatory=$true)]$Command)
    $id = [string]$Command.Id
    $shortDefaultIds = @('answer-short', 'ask-risk', 'next-step')
    $pProp = $Command.PSObject.Properties['Profile']
    $profile = if ($null -ne $pProp -and -not [string]::IsNullOrWhiteSpace([string]$pProp.Value)) {
        ([string]$pProp.Value).Trim().ToLowerInvariant()
    } elseif ($id -in $shortDefaultIds) {
        'short'
    } else {
        'extended'
    }
    $outProp = $Command.PSObject.Properties['OutputMode']
    $outputMode = if ($null -ne $outProp -and -not [string]::IsNullOrWhiteSpace([string]$outProp.Value)) {
        ([string]$outProp.Value).Trim().ToLowerInvariant()
    } else {
        'both'
    }
    $langProp = $Command.PSObject.Properties['Language']
    $language = if ($null -ne $langProp -and -not [string]::IsNullOrWhiteSpace([string]$langProp.Value)) {
        ([string]$langProp.Value).Trim().ToLowerInvariant()
    } else {
        'auto'
    }
    $styleProp = $Command.PSObject.Properties['Style']
    $style = if ($null -ne $styleProp -and -not [string]::IsNullOrWhiteSpace([string]$styleProp.Value)) {
        ([string]$styleProp.Value).Trim().ToLowerInvariant()
    } else {
        'plain'
    }
    $lenProp = $Command.PSObject.Properties['Length']
    $length = if ($null -ne $lenProp -and -not [string]::IsNullOrWhiteSpace([string]$lenProp.Value)) {
        ([string]$lenProp.Value).Trim().ToLowerInvariant()
    } else {
        'standard'
    }
    $trigProp = $Command.PSObject.Properties['TriggerMode']
    $triggerMode = if ($null -ne $trigProp -and -not [string]::IsNullOrWhiteSpace([string]$trigProp.Value)) {
        $tv = ([string]$trigProp.Value).Trim()
        if ($tv -ieq 'oneClick') { 'oneClick' } else { 'manual' }
    } else {
        'manual'
    }
    $autoCopyProp = $Command.PSObject.Properties['AutoCopy']
    $autoCopy = if ($null -ne $autoCopyProp -and $autoCopyProp.Value -is [bool]) { [bool]$autoCopyProp.Value } else { $false }
    $hideProp = $Command.PSObject.Properties['AutoHideSeconds']
    $autoHideSeconds = if ($null -ne $hideProp -and ($hideProp.Value -is [int] -or $hideProp.Value -is [long])) { [int]$hideProp.Value } else { 14 }
    $useNotionProp = $Command.PSObject.Properties['UseNotion']
    $useNotion = if ($null -ne $useNotionProp -and $useNotionProp.Value -is [bool]) { [bool]$useNotionProp.Value } else { $false }
    $notionModeProp = $Command.PSObject.Properties['NotionMode']
    $notionMode = if ($null -ne $notionModeProp -and -not [string]::IsNullOrWhiteSpace([string]$notionModeProp.Value)) { ([string]$notionModeProp.Value).Trim().ToLowerInvariant() } else { 'auto' }
    if ($notionMode -notin @('auto','decisions','tasks','risks','reply')) { $notionMode = 'auto' }
    $notionLimitProp = $Command.PSObject.Properties['NotionLimit']
    $notionLimit = if ($null -ne $notionLimitProp -and ($notionLimitProp.Value -is [int] -or $notionLimitProp.Value -is [long])) { [int]$notionLimitProp.Value } else { 5 }
    if ($notionLimit -lt 1 -or $notionLimit -gt 8) { $notionLimit = 5 }
    $normShortcut = ConvertTo-NormalizedFirefliesShortcut ([string]$Command.Shortcut)
    return [pscustomobject]@{
        Id = $id.Trim()
        Name = ([string]$Command.Name).Trim()
        Prompt = ([string]$Command.Prompt).Trim()
        Shortcut = $normShortcut
        Enabled = [bool]$Command.Enabled
        Profile = $profile
        OutputMode = $outputMode
        Language = $language
        Style = $style
        Length = $length
        TriggerMode = $triggerMode
        AutoCopy = $autoCopy
        AutoHideSeconds = $autoHideSeconds
        UseNotion = $useNotion
        NotionMode = $notionMode
        NotionLimit = $notionLimit
    }
}
function global:Get-FirefliesCommandTemplates {
    @(
        [pscustomobject]@{Id='popraw-pl';Name='Popraw PL';Prompt='Zredaguj treść po polsku, zachowując fakty, znaczenie, stopień stanowczości, negacje, liczby, nazwy, skróty i zobowiązania. Usuń błędy ortograficzne, gramatyczne i interpunkcyjne; nie rozbudowuj bez powodu i nie zmieniaj sensu zdań przeczących.';Shortcut='';Enabled=$false;Profile='extended';OutputMode='both';Language='pl';Style='plain';Length='standard';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14;UseNotion=$false;NotionMode='auto';NotionLimit=5},
        [pscustomobject]@{Id='tlumacz-fr';Name='Tłumacz na francuski';Prompt='Przetłumacz źródło na naturalny francuski, dobierając poziom formalności do źródła. Zachowaj wszystkie nazwy produktów i firm, kwoty, daty, parametry techniczne, przeczenia i warunki; nie tłumacz kodów systemowych.';Shortcut='';Enabled=$false;Profile='extended';OutputMode='both';Language='fr';Style='plain';Length='standard';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14;UseNotion=$false;NotionMode='auto';NotionLimit=5},
        [pscustomobject]@{Id='business-en';Name='Business English';Prompt='Przekształć tekst na naturalny business English (neutralny, profesjonalny ton). Zachowaj sens, liczby, terminy i stopień zobowiązań ("we might" to nie "we will", "not approved" pozostaje "not approved").';Shortcut='';Enabled=$false;Profile='extended';OutputMode='both';Language='en';Style='plain';Length='standard';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14;UseNotion=$false;NotionMode='auto';NotionLimit=5},
        [pscustomobject]@{Id='spotkanie';Name='Podsumuj spotkanie';Prompt='Stwórz wierne podsumowanie wyłącznie z udostępnionych wypowiedzi (Podsumowanie, Kluczowe ustalenia, Decyzje, Działania, Następne kroki). Odróżnij propozycję od decyzji; przy braku danych wpisz „Nie podano”.';Shortcut='';Enabled=$false;Profile='extended';OutputMode='both';Language='pl';Style='structured';Length='standard';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14;UseNotion=$false;NotionMode='auto';NotionLimit=5},
        [pscustomobject]@{Id='zadania';Name='Wyodrębnij zadania';Prompt='Wyodrębnij wyłącznie zadania jawnie uzgodnione lub zlecone w tabeli Markdown: | Zadanie | Właściciel | Termin | Status dowodu |. Nie wymyślaj właścicieli ani terminów; brakujące pola zapisuj „Nie podano”.';Shortcut='';Enabled=$false;Profile='extended';OutputMode='both';Language='pl';Style='table';Length='standard';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14;UseNotion=$false;NotionMode='auto';NotionLimit=5},
        [pscustomobject]@{Id='co-poprawic';Name='Co poprawić?';Prompt='Wskaż najważniejszą, wykonalną poprawkę w komunikacji lub procesie wynikającą wyłącznie z przekazanego materiału oraz krótkie uzasadnienie, bez oceniania rozmówców.';Shortcut='';Enabled=$false;Profile='extended';OutputMode='both';Language='pl';Style='structured';Length='standard';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14;UseNotion=$false;NotionMode='auto';NotionLimit=5},
        [pscustomobject]@{Id='wnioski';Name='Wnioski i ryzyka';Prompt='Wyciągnij wyłącznie wnioski wspierane materiałem. Odróżnij fakty od hipotez, wskaż ryzyka/niejasności, brakujące dane do potwierdzenia i rekomendowany następny krok.';Shortcut='';Enabled=$false;Profile='extended';OutputMode='both';Language='pl';Style='structured';Length='standard';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14;UseNotion=$false;NotionMode='auto';NotionLimit=5},
        [pscustomobject]@{Id='ton';Name='Analiza tonu (Emotion)';Prompt='Analizuj wyłącznie obserwowalne cechy języka i możliwy odbiór wypowiedzi („może brzmieć...”), przytaczając dokładne cytaty ze źródła i podając neutralniejszą alternatywę. Nie stawiaj diagnoz psychologicznych ani ocen osoby.';Shortcut='';Enabled=$false;Profile='extended';OutputMode='both';Language='pl';Style='structured';Length='standard';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14;UseNotion=$false;NotionMode='auto';NotionLimit=5},
        [pscustomobject]@{Id='notion-context';Name='Podpowiedź z Notion (ze źródłami)';Prompt='Odpowiedz krótko na ostatnie pytanie z bieżącej rozmowy, wykorzystując wyłącznie potwierdzone fakty z notatek Notion ([N1], [N2]...). Wyraźnie oznacz status (decyzja/propozycja/zadanie/niepotwierdzone) i wskaż konflikty źródeł; przy braku trafień napisz: Brak danych w Notion.';Shortcut='';Enabled=$false;Profile='extended';OutputMode='both';Language='auto';Style='structured';Length='standard';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14;UseNotion=$true;NotionMode='reply';NotionLimit=5}
    )
}
function global:Get-DefaultFirefliesCommands {
    @(
        [pscustomobject]@{Id='summarize';Name='Podsumuj';Prompt='Podsumuj zwięźle ten fragment rozmowy w 3–5 krótkich punktach (kluczowe ustalenia, otwarte tematy i kolejne kroki). Nie wymyślaj faktów, dat ani decyzji spoza tekstu.';Shortcut='Ctrl+Alt+1';Enabled=$true;Profile='extended';OutputMode='both';Language='auto';Style='structured';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14},
        [pscustomobject]@{Id='translate-fr';Name='Przetłumacz na francuski';Prompt='Przetłumacz podany fragment rozmowy na naturalny, profesjonalny język francuski. Zachowaj znaczenie, nazwy własne, daty i liczby. Zwróć wyłącznie gotowe tłumaczenie po francusku.';Shortcut='Ctrl+Alt+2';Enabled=$true;Profile='extended';OutputMode='both';Language='fr';Style='plain';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14},
        [pscustomobject]@{Id='assess-risk';Name='Oszacuj ryzyko';Prompt='Wskaż w krótkiej liście wypunktowanej główne ryzyka, niejasności, zależności i brakujące ustalenia wynikające wyłącznie z tego fragmentu rozmowy oraz 1 konkretne pytanie zabezpieczające. Nie wymyślaj faktów.';Shortcut='Ctrl+Alt+3';Enabled=$true;Profile='extended';OutputMode='both';Language='auto';Style='structured';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14},
        [pscustomobject]@{Id='answer-short';Name='Odpowiedz krótko';Prompt='Zaproponuj jedno lub dwa krótkie, naturalne zdania do powiedzenia w odpowiedzi na ostatnie pytanie. Jeśli rozmowa nie zawiera pytania, zaproponuj jedno użyteczne dopytanie.';Shortcut='Ctrl+Alt+7';Enabled=$true;Profile='short';OutputMode='widget';Language='auto';Style='plain';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14}
    )
}
function global:ConvertTo-NormalizedFirefliesShortcut {
    param([string]$Shortcut)
    $raw = ([string]$Shortcut).Trim()
    if ([string]::IsNullOrWhiteSpace($raw)) { return '' }
    $parts = @($raw -split '\+' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    if ($parts.Count -lt 3) { return $raw }
    $hasCtrl = $false; $hasAlt = $false; $hasShift = $false; $key = ''
    foreach ($p in $parts) {
        $u = $p.ToUpperInvariant()
        if ($u -eq 'CTRL' -or $u -eq 'CONTROL') { $hasCtrl = $true }
        elseif ($u -eq 'ALT') { $hasAlt = $true }
        elseif ($u -eq 'SHIFT') { $hasShift = $true }
        elseif (-not $key) { $key = $u }
        else { return $raw }
    }
    if (-not ($hasCtrl -and $hasAlt -and $key)) { return $raw }
    return ('Ctrl+Alt+' + $(if ($hasShift) { 'Shift+' } else { '' }) + $key)
}
function global:Get-FirefliesShortcutWarning {
    param(
        [string]$Shortcut,
        [object[]]$Commands = @(),
        [string]$ExcludeId = ''
    )
    $norm = ConvertTo-NormalizedFirefliesShortcut $Shortcut
    if ([string]::IsNullOrWhiteSpace($norm)) {
        return @{ normalized = ''; valid = $true; altGr = $false; conflictName = '' }
    }
    $valid = $norm -match '^Ctrl\+Alt\+(Shift\+)?(F([1-9]|1[0-9]|2[0-4])|[A-Z0-9])$'
    $altGr = $valid -and ($norm -match '^Ctrl\+Alt\+[A-Z]$')
    $conflictName = ''
    if ($valid -and $null -ne $Commands) {
        $targetKey = $norm.ToUpperInvariant()
        foreach ($c in $Commands) {
            if ($null -eq $c -or -not [bool]$c.Enabled) { continue }
            if ($ExcludeId -and [string]$c.Id -ceq $ExcludeId) { continue }
            $other = (ConvertTo-NormalizedFirefliesShortcut ([string]$c.Shortcut)).ToUpperInvariant()
            if ($other -and $other -eq $targetKey) {
                $conflictName = [string]$c.Name
                break
            }
        }
    }
    return @{ normalized = $norm; valid = [bool]$valid; altGr = [bool]$altGr; conflictName = $conflictName }
}
function global:Assert-FirefliesCommands {
    param([object[]]$Commands)
    if ($null -eq $Commands -or $Commands.Count -eq 0 -or $Commands.Count -gt 200) { throw 'Nieprawidłowa liczba poleceń (wymagane 1–200).' }
    $ids=@{}; $shortcuts=@{}
    foreach($c in $Commands) {
        if ([string]$c.Id -notmatch '^[a-zA-Z0-9_-]{1,40}$' -or $ids.ContainsKey(([string]$c.Id).ToLowerInvariant())) { throw 'Identyfikatory poleceń muszą być unikalne.' }
        $ids[([string]$c.Id).ToLowerInvariant()]=$true
        if ([string]::IsNullOrWhiteSpace([string]$c.Name) -or ([string]$c.Name).Length -gt 80) { throw 'Nazwa polecenia jest pusta lub zbyt długa (maks. 80 znaków).' }
        if ([string]::IsNullOrWhiteSpace([string]$c.Prompt) -or ([string]$c.Prompt).Length -gt 12000) { throw 'Instrukcja polecenia jest pusta lub zbyt długa (maks. 12000 znaków).' }
        if ($c.Enabled -isnot [bool]) { throw 'Nieprawidłowy status polecenia.' }
        $profileProp = $c.PSObject.Properties['Profile']
        if ($null -ne $profileProp -and -not [string]::IsNullOrWhiteSpace([string]$profileProp.Value)) {
            $pVal = ([string]$profileProp.Value).Trim().ToLowerInvariant()
            if ($pVal -notin @('short','extended')) { throw 'Nieprawidłowy profil odpowiedzi polecenia.' }
        }
        $outProp = $c.PSObject.Properties['OutputMode']
        if ($null -ne $outProp -and -not [string]::IsNullOrWhiteSpace([string]$outProp.Value)) {
            $oVal = ([string]$outProp.Value).Trim().ToLowerInvariant()
            if ($oVal -notin @('widget','full','both')) { throw 'Nieprawidłowy tryb wyniku polecenia (widget/full/both).' }
        }
        $langProp = $c.PSObject.Properties['Language']
        if ($null -ne $langProp -and -not [string]::IsNullOrWhiteSpace([string]$langProp.Value)) {
            $lVal = ([string]$langProp.Value).Trim().ToLowerInvariant()
            if ($lVal -ne 'auto' -and $lVal -notmatch '^[a-z]{2,8}$') { throw 'Nieprawidłowy kod języka polecenia.' }
        }
        $styleProp = $c.PSObject.Properties['Style']
        if ($null -ne $styleProp -and -not [string]::IsNullOrWhiteSpace([string]$styleProp.Value)) {
            $sVal = ([string]$styleProp.Value).Trim().ToLowerInvariant()
            if ($sVal -notin @('plain','structured','table')) { throw 'Nieprawidłowy styl formatowania polecenia.' }
        }
        $lenProp = $c.PSObject.Properties['Length']
        if ($null -ne $lenProp -and -not [string]::IsNullOrWhiteSpace([string]$lenProp.Value)) {
            $lnVal = ([string]$lenProp.Value).Trim().ToLowerInvariant()
            if ($lnVal -notin @('brief','standard','detailed')) { throw 'Nieprawidłowa szczegółowość polecenia (brief/standard/detailed).' }
        }
        $trigProp = $c.PSObject.Properties['TriggerMode']
        if ($null -ne $trigProp -and -not [string]::IsNullOrWhiteSpace([string]$trigProp.Value)) {
            $tVal = ([string]$trigProp.Value).Trim()
            if ($tVal -notin @('manual','oneClick')) { throw 'Nieprawidłowy tryb uruchamiania polecenia.' }
        }
        $autoCopyProp = $c.PSObject.Properties['AutoCopy']
        if ($null -ne $autoCopyProp -and $null -ne $autoCopyProp.Value -and $autoCopyProp.Value -isnot [bool]) {
            throw 'Nieprawidłowa wartość AutoCopy.'
        }
        $hideProp = $c.PSObject.Properties['AutoHideSeconds']
        if ($null -ne $hideProp -and $null -ne $hideProp.Value) {
            if (($hideProp.Value -isnot [int] -and $hideProp.Value -isnot [long]) -or [int]$hideProp.Value -lt 0 -or [int]$hideProp.Value -gt 120) {
                throw 'Nieprawidłowy czas autoukrywania (0–120 s).'
            }
        }
        $useNotionProp = $c.PSObject.Properties['UseNotion']
        if ($null -ne $useNotionProp -and $null -ne $useNotionProp.Value -and $useNotionProp.Value -isnot [bool]) {
            throw 'Nieprawidłowa wartość UseNotion.'
        }
        $notionModeProp = $c.PSObject.Properties['NotionMode']
        if ($null -ne $notionModeProp -and -not [string]::IsNullOrWhiteSpace([string]$notionModeProp.Value)) {
            $nmVal = ([string]$notionModeProp.Value).Trim().ToLowerInvariant()
            if ($nmVal -notin @('auto','decisions','tasks','risks','reply')) { throw 'Nieprawidłowy tryb Notion polecenia.' }
        }
        $notionLimitProp = $c.PSObject.Properties['NotionLimit']
        if ($null -ne $notionLimitProp -and $null -ne $notionLimitProp.Value) {
            if (($notionLimitProp.Value -isnot [int] -and $notionLimitProp.Value -isnot [long]) -or [int]$notionLimitProp.Value -lt 1 -or [int]$notionLimitProp.Value -gt 8) {
                throw 'Nieprawidłowy limit źródeł Notion (1–8).'
            }
        }
        $shortcut = ConvertTo-NormalizedFirefliesShortcut ([string]$c.Shortcut)
        if ($shortcut -and $shortcut -notmatch '^Ctrl\+Alt\+(Shift\+)?(F([1-9]|1[0-9]|2[0-4])|[A-Z0-9])$') { throw 'Nieprawidłowy format skrótu.' }
        if ($c.Enabled -and $shortcut) {
            $key=$shortcut.ToUpperInvariant()
            if ($shortcuts.ContainsKey($key)) {
                throw ('Skrót ' + $shortcut + ' jest już przypisany do aktywnego polecenia „' + $shortcuts[$key] + '”. Wybierz inny skrót.')
            }
            $shortcuts[$key]=[string]$c.Name
        }
    }
    return $true
}
function global:Save-FirefliesCommands {
    param([Parameter(Mandatory=$true)][string]$Path,[Parameter(Mandatory=$true)][object[]]$Commands)
    [void](Assert-FirefliesCommands $Commands)
    $normalized = @($Commands | ForEach-Object { ConvertTo-NormalizedFirefliesCommand $_ })
    $directory=[IO.Path]::GetDirectoryName($Path)
    if (![IO.Directory]::Exists($directory)) { [void][IO.Directory]::CreateDirectory($directory) }
    $json=ConvertTo-Json -InputObject @($normalized) -Depth 5
    $tmp=Join-Path $directory ('.commands-'+[guid]::NewGuid().ToString('N')+'.tmp')
    $backup=$null
    try {
        [IO.File]::WriteAllText($tmp,$json,(New-Object Text.UTF8Encoding($true)))
        if ([IO.File]::Exists($Path)) {
            $backup=Join-Path $directory ('commands-'+[DateTime]::UtcNow.ToString('yyyyMMddHHmmss')+'-'+[guid]::NewGuid().ToString('N').Substring(0,8)+'.bak')
            [IO.File]::Replace($tmp,$Path,$backup)
        } else { [IO.File]::Move($tmp,$Path) }
    } finally { if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) } }
}
function global:Read-FirefliesCommands {
    param([Parameter(Mandatory=$true)][string]$Path)
    if (![IO.File]::Exists($Path)) { return @(Get-DefaultFirefliesCommands) }
    $raw = [IO.File]::ReadAllText($Path,[Text.Encoding]::UTF8)
    $parsed=ConvertFrom-Json -InputObject $raw
    $listSource = if ($null -ne $parsed -and $null -ne $parsed.PSObject.Properties['commands']) { $parsed.commands } else { $parsed }
    $rawList = @($listSource | ForEach-Object { $_ })
    [void](Assert-FirefliesCommands $rawList)
    $migrated = @($rawList | ForEach-Object { ConvertTo-NormalizedFirefliesCommand $_ })
    return $migrated
}
function global:Export-FirefliesCommands {
    param([Parameter(Mandatory=$true)][string]$Path,[Parameter(Mandatory=$true)][object[]]$Commands)
    [void](Assert-FirefliesCommands $Commands)
    $normalized = @($Commands | ForEach-Object { ConvertTo-NormalizedFirefliesCommand $_ })
    $directory=[IO.Path]::GetDirectoryName($Path)
    if (![IO.Directory]::Exists($directory)) { [void][IO.Directory]::CreateDirectory($directory) }
    $json=ConvertTo-Json -InputObject @($normalized) -Depth 5
    [IO.File]::WriteAllText($Path,$json,(New-Object Text.UTF8Encoding($true)))
}
function global:Import-FirefliesCommands {
    param([Parameter(Mandatory=$true)][string]$SourcePath,[Parameter(Mandatory=$true)][string]$TargetPath)
    if (![IO.File]::Exists($SourcePath)) { throw 'Wybrany plik importu nie istnieje.' }
    $imported = @(Read-FirefliesCommands -Path $SourcePath)
    Save-FirefliesCommands -Path $TargetPath -Commands $imported
    return $imported
}
function global:Restore-FirefliesCommandsBackup {
    param([Parameter(Mandatory=$true)][string]$Path)
    $directory=[IO.Path]::GetDirectoryName($Path)
    if (![IO.Directory]::Exists($directory)) { throw 'Brak katalogu kopii zapasowych.' }
    $latest = Get-ChildItem -LiteralPath $directory -Filter 'commands-*.bak' -File | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
    if ($null -eq $latest) { throw 'Nie znaleziono żadnej kopii zapasowej .bak.' }
    $restored = @(Read-FirefliesCommands -Path $latest.FullName)
    Save-FirefliesCommands -Path $Path -Commands $restored
    return $restored
}
