#requires -version 5.1
function global:ConvertTo-NormalizedFirefliesRole {
    param([string]$Role)
    if ([string]::IsNullOrWhiteSpace($Role)) { return 'auto' }
    $clean = ([regex]::Replace($Role, '[\x00-\x1F\x7F<>]', ' ') -replace '\s+', ' ').Trim()
    if ($clean.Length -gt 120) { $clean = $clean.Substring(0, 120).Trim() }
    if ([string]::IsNullOrWhiteSpace($clean)) { return 'auto' }
    switch ($clean.ToLowerInvariant()) {
        'auto' { return 'auto' }
        'default' { return 'auto' }
        'domyslna' { return 'auto' }
        'domyślna' { return 'auto' }
        'automatyczna' { return 'auto' }
        'automatyczna (auto)' { return 'auto' }
        'neutral' { return 'neutral' }
        'neutralna' { return 'neutral' }
        'neutralna (brak roli)' { return 'neutral' }
        'neutralna (neutral)' { return 'neutral' }
        'none' { return 'neutral' }
        'brak' { return 'neutral' }
        'pm' { return 'pm' }
        'project-manager' { return 'pm' }
        'project manager' { return 'pm' }
        'project manager (pm)' { return 'pm' }
        'service-manager' { return 'service-manager' }
        'service manager' { return 'service-manager' }
        'service manager (service-manager)' { return 'service-manager' }
        'sm' { return 'service-manager' }
        'pm-sm' { return 'pm-sm' }
        'pm/sm' { return 'pm-sm' }
        'pm / service manager' { return 'pm-sm' }
        'pm / service manager (pm-sm)' { return 'pm-sm' }
        'pm / service mgr' { return 'pm-sm' }
        'project & service manager' { return 'pm-sm' }
        'tech-lead' { return 'tech-lead' }
        'tech lead' { return 'tech-lead' }
        'tech lead (tech-lead)' { return 'tech-lead' }
        'architect' { return 'tech-lead' }
        'architekt' { return 'tech-lead' }
        default { return $clean }
    }
}
function global:ConvertTo-NormalizedFirefliesModel {
    param([string]$Model)
    if ([string]::IsNullOrWhiteSpace($Model)) { return '' }
    $clean = ([regex]::Replace($Model, '[\x00-\x1F\x7F<>]', ' ') -replace '\s+', ' ').Trim()
    if ([string]::IsNullOrWhiteSpace($clean) -or $clean -ieq '(domyślny sesji)' -or $clean -ieq '(domyslny sesji)' -or $clean -ieq 'default' -or $clean -ieq 'auto') {
        return ''
    }
    return $clean
}
function global:ConvertTo-NormalizedFirefliesReasoningEffort {
    param([string]$Effort)
    if ([string]::IsNullOrWhiteSpace($Effort)) { return 'auto' }
    $clean = ([regex]::Replace($Effort, '[\x00-\x1F\x7F<>]', ' ') -replace '\s+', ' ').Trim().ToLowerInvariant()
    switch ($clean) {
        'auto' { return 'auto' }
        'default' { return 'auto' }
        'domyslna' { return 'auto' }
        'domyślna' { return 'auto' }
        'domyślna (auto)' { return 'auto' }
        'domyslna (auto)' { return 'auto' }
        'off' { return 'off' }
        'none' { return 'none' }
        'minimal' { return 'minimal' }
        'low' { return 'low' }
        'medium' { return 'medium' }
        'high' { return 'high' }
        'xhigh' { return 'xhigh' }
        default { return $clean }
    }
}
function global:ConvertTo-NormalizedFirefliesTag {
    param([string]$Value, [string]$DefaultValue = 'all')
    if ([string]::IsNullOrWhiteSpace($Value)) { return $DefaultValue }
    $clean = ([regex]::Replace($Value, '[\x00-\x1F\x7F<>]', ' ') -replace '\s+', ' ').Trim()
    if ($clean.Length -gt 40) { $clean = $clean.Substring(0, 40).Trim() }
    if ([string]::IsNullOrWhiteSpace($clean)) { return $DefaultValue }
    switch ($clean.ToLowerInvariant()) {
        'all' { return 'all' }
        'wszystkie' { return 'all' }
        'wszystkie profile' { return 'all' }
        'wszystkie (all)' { return 'all' }
        'spotkanie (meeting)' { return 'meeting' }
        'sprzedaż (sales)' { return 'sales' }
        'sprzedaz (sales)' { return 'sales' }
        'delivery (delivery)' { return 'delivery' }
        'executive (executive)' { return 'executive' }
        'ogólne (ogólne)' { return 'ogólne' }
        'ogolne' { return 'ogólne' }
        'podsumowanie' { return 'podsumowanie' }
        'ryzyko' { return 'ryzyko' }
        'język' { return 'język' }
        'jezyk' { return 'język' }
        'notion' { return 'notion' }
        'ton' { return 'ton' }
        default { return $clean }
    }
}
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
    $autoHideSeconds = if ($null -ne $hideProp -and ($hideProp.Value -is [int] -or $hideProp.Value -is [long]) -and [int]$hideProp.Value -ge 0 -and [int]$hideProp.Value -le 120) { [int]$hideProp.Value } else { 14 }
    $useNotionProp = $Command.PSObject.Properties['UseNotion']
    $useNotion = if ($null -ne $useNotionProp -and $useNotionProp.Value -is [bool]) { [bool]$useNotionProp.Value } else { $false }
    $notionModeProp = $Command.PSObject.Properties['NotionMode']
    $notionMode = if ($null -ne $notionModeProp -and -not [string]::IsNullOrWhiteSpace([string]$notionModeProp.Value)) { ([string]$notionModeProp.Value).Trim().ToLowerInvariant() } else { 'auto' }
    if ($notionMode -notin @('auto','decisions','tasks','risks','reply')) { $notionMode = 'auto' }
    $notionLimitProp = $Command.PSObject.Properties['NotionLimit']
    $notionLimit = if ($null -ne $notionLimitProp -and ($notionLimitProp.Value -is [int] -or $notionLimitProp.Value -is [long])) { [int]$notionLimitProp.Value } else { 5 }
    if ($notionLimit -lt 1 -or $notionLimit -gt 8) { $notionLimit = 5 }
    $roleProp = $Command.PSObject.Properties['Role']
    if ($null -eq $roleProp) { $roleProp = $Command.PSObject.Properties['role'] }
    $role = ConvertTo-NormalizedFirefliesRole ([string]$(if ($null -ne $roleProp) { $roleProp.Value } else { '' }))
    $modelProp = $Command.PSObject.Properties['Model']
    if ($null -eq $modelProp) { $modelProp = $Command.PSObject.Properties['model'] }
    $model = ConvertTo-NormalizedFirefliesModel ([string]$(if ($null -ne $modelProp) { $modelProp.Value } else { '' }))
    $effortProp = $Command.PSObject.Properties['ReasoningEffort']
    if ($null -eq $effortProp) { $effortProp = $Command.PSObject.Properties['reasoningEffort'] }
    $reasoningEffort = ConvertTo-NormalizedFirefliesReasoningEffort ([string]$(if ($null -ne $effortProp) { $effortProp.Value } else { '' }))
    $normShortcut = ConvertTo-NormalizedFirefliesShortcut ([string]$Command.Shortcut)
    $windowProp = $Command.PSObject.Properties['WindowSeconds']
    $windowSeconds = if ($null -ne $windowProp -and $null -ne $windowProp.Value -and
        ($windowProp.Value -is [int] -or $windowProp.Value -is [long]) -and
        [int]$windowProp.Value -in @(30,60,120)) { [int]$windowProp.Value } else { $null }
    $coolProp = $Command.PSObject.Properties['CooldownSeconds']
    $cooldownSeconds = if ($null -ne $coolProp -and $null -ne $coolProp.Value -and
        ($coolProp.Value -is [int] -or $coolProp.Value -is [long]) -and
        [int]$coolProp.Value -ge 0 -and [int]$coolProp.Value -le 300) { [int]$coolProp.Value } else { $null }
    $costProp = $Command.PSObject.Properties['MaxCostUsd']
    $maxCostUsd = $null
    if ($null -ne $costProp -and $null -ne $costProp.Value -and
        ($costProp.Value -is [int] -or $costProp.Value -is [long] -or $costProp.Value -is [double] -or $costProp.Value -is [decimal])) {
        $costVal = [double]$costProp.Value
        if (-not [double]::IsNaN($costVal) -and -not [double]::IsInfinity($costVal) -and $costVal -gt 0 -and $costVal -le 5.0) {
            $maxCostUsd = [math]::Round($costVal, 4)
        }
    }
    $autoAudioProp = $Command.PSObject.Properties['AutoAudio']
    $autoAudio = if ($null -ne $autoAudioProp -and $autoAudioProp.Value -is [bool]) { [bool]$autoAudioProp.Value } else { $false }
    $wpProp = $Command.PSObject.Properties['WorkProfile']
    if ($null -eq $wpProp) { $wpProp = $Command.PSObject.Properties['workProfile'] }
    $workProfile = ConvertTo-NormalizedFirefliesTag ([string]$(if ($null -ne $wpProp) { $wpProp.Value } else { '' })) 'all'
    $catProp = $Command.PSObject.Properties['Category']
    if ($null -eq $catProp) { $catProp = $Command.PSObject.Properties['category'] }
    $category = ConvertTo-NormalizedFirefliesTag ([string]$(if ($null -ne $catProp) { $catProp.Value } else { '' })) 'ogólne'
    $favProp = $Command.PSObject.Properties['Favorite']
    if ($null -eq $favProp) { $favProp = $Command.PSObject.Properties['favorite'] }
    $favorite = if ($null -ne $favProp -and $favProp.Value -is [bool]) { [bool]$favProp.Value } else { $false }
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
        Role = $role
        Model = $model
        ReasoningEffort = $reasoningEffort
        TriggerMode = $triggerMode
        AutoCopy = $autoCopy
        AutoHideSeconds = $autoHideSeconds
        UseNotion = $useNotion
        NotionMode = $notionMode
        NotionLimit = $notionLimit
        WindowSeconds = $windowSeconds
        CooldownSeconds = $cooldownSeconds
        MaxCostUsd = $maxCostUsd
        AutoAudio = $autoAudio
        WorkProfile = $workProfile
        Category = $category
        Favorite = $favorite
    }
}
function global:Get-FirefliesCommandTemplates {
    $list = @(
        [pscustomobject]@{Id='popraw-pl';Name='Popraw PL';Prompt='Zredaguj treść po polsku, zachowując fakty, znaczenie, stopień stanowczości, negacje, liczby, nazwy, skróty i zobowiązania. Usuń błędy ortograficzne, gramatyczne i interpunkcyjne; nie rozbudowuj bez powodu i nie zmieniaj sensu zdań przeczących.';Shortcut='';Enabled=$false;Profile='extended';OutputMode='both';Language='pl';Style='plain';Length='standard';Role='neutral';Model='';ReasoningEffort='auto';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14;UseNotion=$false;NotionMode='auto';NotionLimit=5},
        [pscustomobject]@{Id='tlumacz-fr';Name='Tłumacz na francuski';Prompt='Przetłumacz źródło na naturalny francuski, dobierając poziom formalności do źródła. Zachowaj wszystkie nazwy produktów i firm, kwoty, daty, parametry techniczne, przeczenia i warunki; nie tłumacz kodów systemowych.';Shortcut='';Enabled=$false;Profile='extended';OutputMode='both';Language='fr';Style='plain';Length='standard';Role='neutral';Model='';ReasoningEffort='auto';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14;UseNotion=$false;NotionMode='auto';NotionLimit=5},
        [pscustomobject]@{Id='business-en';Name='Business English';Prompt='Przekształć tekst na naturalny business English (neutralny, profesjonalny ton). Zachowaj sens, liczby, terminy i stopień zobowiązań ("we might" to nie "we will", "not approved" pozostaje "not approved").';Shortcut='';Enabled=$false;Profile='extended';OutputMode='both';Language='en';Style='plain';Length='standard';Role='neutral';Model='';ReasoningEffort='auto';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14;UseNotion=$false;NotionMode='auto';NotionLimit=5},
        [pscustomobject]@{Id='spotkanie';Name='Podsumuj spotkanie';Prompt='Stwórz wierne podsumowanie wyłącznie z udostępnionych wypowiedzi (Podsumowanie, Kluczowe ustalenia, Decyzje, Działania, Następne kroki). Odróżnij propozycję od decyzji; przy braku danych wpisz „Nie podano”.';Shortcut='';Enabled=$false;Profile='extended';OutputMode='both';Language='pl';Style='structured';Length='standard';Role='pm';Model='';ReasoningEffort='auto';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14;UseNotion=$false;NotionMode='auto';NotionLimit=5},
        [pscustomobject]@{Id='zadania';Name='Wyodrębnij zadania';Prompt='Wyodrębnij wyłącznie zadania jawnie uzgodnione lub zlecone w tabeli Markdown: | Zadanie | Właściciel | Termin | Status dowodu |. Nie wymyślaj właścicieli ani terminów; brakujące pola zapisuj „Nie podano”.';Shortcut='';Enabled=$false;Profile='extended';OutputMode='both';Language='pl';Style='table';Length='standard';Role='pm';Model='';ReasoningEffort='auto';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14;UseNotion=$false;NotionMode='auto';NotionLimit=5},
        [pscustomobject]@{Id='co-poprawic';Name='Co poprawić?';Prompt='Wskaż najważniejszą, wykonalną poprawkę w komunikacji lub procesie wynikającą wyłącznie z przekazanego materiału oraz krótkie uzasadnienie, bez oceniania rozmówców.';Shortcut='';Enabled=$false;Profile='extended';OutputMode='both';Language='pl';Style='structured';Length='standard';Role='service-manager';Model='';ReasoningEffort='auto';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14;UseNotion=$false;NotionMode='auto';NotionLimit=5},
        [pscustomobject]@{Id='wnioski';Name='Wnioski i ryzyka';Prompt='Wyciągnij wyłącznie wnioski wspierane materiałem. Odróżnij fakty od hipotez, wskaż ryzyka/niejasności, brakujące dane do potwierdzenia i rekomendowany następny krok.';Shortcut='';Enabled=$false;Profile='extended';OutputMode='both';Language='pl';Style='structured';Length='standard';Role='pm-sm';Model='';ReasoningEffort='auto';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14;UseNotion=$false;NotionMode='auto';NotionLimit=5},
        [pscustomobject]@{Id='ton';Name='Analiza tonu (Emotion)';Prompt='Analizuj wyłącznie obserwowalne cechy języka i możliwy odbiór wypowiedzi („może brzmieć...”), przytaczając dokładne cytaty ze źródła i podając neutralniejszą alternatywę. Nie stawiaj diagnoz psychologicznych ani ocen osoby.';Shortcut='';Enabled=$false;Profile='extended';OutputMode='both';Language='pl';Style='structured';Length='standard';Role='neutral';Model='';ReasoningEffort='auto';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14;UseNotion=$false;NotionMode='auto';NotionLimit=5},
        [pscustomobject]@{Id='notion-context';Name='Podpowiedź z Notion (ze źródłami)';Prompt='Odpowiedz krótko na ostatnie pytanie z bieżącej rozmowy, wykorzystując wyłącznie potwierdzone fakty z notatek Notion ([N1], [N2]...). Wyraźnie oznacz status (decyzja/propozycja/zadanie/niepotwierdzone) i wskaż konflikty źródeł; przy braku trafień napisz: Brak danych w Notion.';Shortcut='';Enabled=$false;Profile='extended';OutputMode='both';Language='auto';Style='structured';Length='standard';Role='pm-sm';Model='';ReasoningEffort='auto';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14;UseNotion=$true;NotionMode='reply';NotionLimit=5}
        [pscustomobject]@{Id='template-ask-risk';Name='Dopytaj o ryzyko';Prompt='Zaproponuj jedno konkretne pytanie o ryzyko, zależności, termin lub odpowiedzialność, wynikające wyłącznie z kontekstu. Nie wymyślaj faktów.';Shortcut='';Enabled=$false;Profile='short';OutputMode='widget';Language='auto';Style='plain';Length='brief';Role='auto';Model='';ReasoningEffort='auto';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14;UseNotion=$false;NotionMode='auto';NotionLimit=5}
        [pscustomobject]@{Id='template-next-step';Name='Ustal konkret';Prompt='Zaproponuj krótkie zdanie prowadzące do ustalenia następnego działania. Nie wymyślaj dat, kosztów ani właścicieli.';Shortcut='';Enabled=$false;Profile='short';OutputMode='widget';Language='auto';Style='plain';Length='brief';Role='auto';Model='';ReasoningEffort='auto';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14;UseNotion=$false;NotionMode='auto';NotionLimit=5}
        [pscustomobject]@{Id='template-translate-last-fr';Name='Ostatnie zdanie po francusku';Prompt='Na podstawie kontekstu przetłumacz na naturalny francuski wyłącznie ostatnie zdanie ostatniej wypowiedzi. Zachowaj znaczenie, liczby, nazwy własne i przeczenia. Nie dopowiadaj faktów. Zwróć wyłącznie tłumaczenie tego zdania.';Shortcut='';Enabled=$false;Profile='short';OutputMode='widget';Language='fr';Style='plain';Length='brief';Role='neutral';Model='';ReasoningEffort='auto';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14;UseNotion=$false;NotionMode='auto';NotionLimit=5}
    )
    $execPath = Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'scripts\ExecutiveCommandTemplates.ps1'
    if (-not (Test-Path 'Function:\Get-FfExecutiveCommandTemplates') -and [IO.File]::Exists($execPath)) {
        try { . $execPath } catch {}
    }
    if (Test-Path 'Function:\Get-FfExecutiveCommandTemplates') {
        $list += @(Get-FfExecutiveCommandTemplates)
    }
    return $list
}
function global:Get-DefaultFirefliesCommands {
    @(
        [pscustomobject]@{Id='summarize';Name='Podsumuj';Prompt='Podsumuj zwięźle ten fragment rozmowy w 3–5 krótkich punktach (kluczowe ustalenia, otwarte tematy i kolejne kroki). Nie wymyślaj faktów, dat ani decyzji spoza tekstu.';Shortcut='Ctrl+Alt+1';Enabled=$true;Profile='extended';OutputMode='both';Language='auto';Style='structured';Role='auto';Model='';ReasoningEffort='auto';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14},
        [pscustomobject]@{Id='translate-fr';Name='Przetłumacz na francuski';Prompt='Przetłumacz podany fragment rozmowy na naturalny, profesjonalny język francuski. Zachowaj znaczenie, nazwy własne, daty i liczby. Zwróć wyłącznie gotowe tłumaczenie po francusku.';Shortcut='Ctrl+Alt+2';Enabled=$true;Profile='extended';OutputMode='both';Language='fr';Style='plain';Role='neutral';Model='';ReasoningEffort='auto';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14},
        [pscustomobject]@{Id='assess-risk';Name='Oszacuj ryzyko';Prompt='Wskaż w krótkiej liście wypunktowanej główne ryzyka, niejasności, zależności i brakujące ustalenia wynikające wyłącznie z tego fragmentu rozmowy oraz 1 konkretne pytanie zabezpieczające. Nie wymyślaj faktów.';Shortcut='Ctrl+Alt+3';Enabled=$true;Profile='extended';OutputMode='both';Language='auto';Style='structured';Role='auto';Model='';ReasoningEffort='auto';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14},
        [pscustomobject]@{Id='answer-short';Name='Odpowiedz krótko';Prompt='Zaproponuj jedno lub dwa krótkie, naturalne zdania do powiedzenia w odpowiedzi na ostatnie pytanie. Jeśli rozmowa nie zawiera pytania, zaproponuj jedno użyteczne dopytanie.';Shortcut='Ctrl+Alt+7';Enabled=$true;Profile='short';OutputMode='widget';Language='auto';Style='plain';Role='auto';Model='';ReasoningEffort='auto';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14}
        [pscustomobject]@{Id='ask-risk';Name='Dopytaj o ryzyko';Prompt='Zaproponuj jedno konkretne pytanie o ryzyko, zależności, termin lub odpowiedzialność, wynikające wyłącznie z kontekstu. Nie wymyślaj faktów.';Shortcut='';Enabled=$true;Profile='short';OutputMode='widget';Language='auto';Style='plain';Role='auto';Model='';ReasoningEffort='auto';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14}
        [pscustomobject]@{Id='next-step';Name='Ustal konkret';Prompt='Zaproponuj krótkie zdanie prowadzące do ustalenia następnego działania. Nie wymyślaj dat, kosztów ani właścicieli.';Shortcut='';Enabled=$true;Profile='short';OutputMode='widget';Language='auto';Style='plain';Role='auto';Model='';ReasoningEffort='auto';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14}
        [pscustomobject]@{Id='translate-last-fr';Name='Ostatnie zdanie po francusku';Prompt='Na podstawie kontekstu przetłumacz na naturalny francuski wyłącznie ostatnie zdanie ostatniej wypowiedzi. Zachowaj znaczenie, liczby, nazwy własne i przeczenia. Nie dopowiadaj faktów. Zwróć wyłącznie tłumaczenie tego zdania.';Shortcut='';Enabled=$true;Profile='short';OutputMode='widget';Language='fr';Style='plain';Role='neutral';Model='';ReasoningEffort='auto';TriggerMode='manual';AutoCopy=$false;AutoHideSeconds=14}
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
        $windowProp = $c.PSObject.Properties['WindowSeconds']
        if ($null -ne $windowProp -and $null -ne $windowProp.Value -and
            (($windowProp.Value -isnot [int] -and $windowProp.Value -isnot [long]) -or
             [int]$windowProp.Value -notin @(30,60,120))) { throw 'Invalid WindowSeconds (30, 60 or 120).' }
        $coolProp = $c.PSObject.Properties['CooldownSeconds']
        if ($null -ne $coolProp -and $null -ne $coolProp.Value -and
            (($coolProp.Value -isnot [int] -and $coolProp.Value -isnot [long]) -or
             [int]$coolProp.Value -lt 0 -or [int]$coolProp.Value -gt 300)) { throw 'Nieprawidłowy cooldown polecenia (0–300 s).' }
        $costProp = $c.PSObject.Properties['MaxCostUsd']
        if ($null -ne $costProp -and $null -ne $costProp.Value) {
            if (($costProp.Value -isnot [int] -and $costProp.Value -isnot [long] -and $costProp.Value -isnot [double] -and $costProp.Value -isnot [decimal]) -or
                [double]::IsNaN([double]$costProp.Value) -or [double]::IsInfinity([double]$costProp.Value) -or
                [double]$costProp.Value -le 0 -or [double]$costProp.Value -gt 5.0) {
                throw 'Nieprawidłowy limit kosztu polecenia (0.001–5.00 USD).'
            }
        }
        $autoAudioProp = $c.PSObject.Properties['AutoAudio']
        if ($null -ne $autoAudioProp -and $null -ne $autoAudioProp.Value -and $autoAudioProp.Value -isnot [bool]) {
            throw 'Nieprawidłowa wartość AutoAudio.'
        }
        foreach ($tagKey in @('WorkProfile', 'Category')) {
            $tp = $c.PSObject.Properties[$tagKey]
            if ($null -ne $tp -and $null -ne $tp.Value) {
                $tStr = [string]$tp.Value
                if ($tStr.Length -gt 40 -or $tStr -match '[\x00-\x1F\x7F<>]') {
                    throw ('Nieprawidłowa wartość pola ' + $tagKey + ' (maks. 40 znaków).')
                }
            }
        }
        $favProp = $c.PSObject.Properties['Favorite']
        if ($null -ne $favProp -and $null -ne $favProp.Value -and $favProp.Value -isnot [bool]) {
            throw 'Nieprawidłowa wartość Favorite.'
        }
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
        $roleProp = $c.PSObject.Properties['Role']
        if ($null -ne $roleProp -and $null -ne $roleProp.Value) {
            $rStr = [string]$roleProp.Value
            if ($rStr.Length -gt 120 -or $rStr -match '[\x00-\x1F\x7F]') {
                throw 'Nieprawidłowa rola polecenia (maks. 120 znaków, bez znaków sterujących).'
            }
        }
        $modelProp = $c.PSObject.Properties['Model']
        if ($null -eq $modelProp) { $modelProp = $c.PSObject.Properties['model'] }
        if ($null -ne $modelProp -and -not [string]::IsNullOrWhiteSpace([string]$modelProp.Value)) {
            $mNorm = ConvertTo-NormalizedFirefliesModel ([string]$modelProp.Value)
            if ($mNorm -and $mNorm -cnotmatch '^[A-Za-z0-9._-]{3,60}$') {
                throw 'Nieprawidłowy identyfikator modelu OpenAI (3–60 znaków: litery, cyfry, . _ -).'
            }
        }
        $effortProp = $c.PSObject.Properties['ReasoningEffort']
        if ($null -eq $effortProp) { $effortProp = $c.PSObject.Properties['reasoningEffort'] }
        if ($null -ne $effortProp -and -not [string]::IsNullOrWhiteSpace([string]$effortProp.Value)) {
            $eNorm = ConvertTo-NormalizedFirefliesReasoningEffort ([string]$effortProp.Value)
            if ($eNorm -notin @('auto','off','none','minimal','low','medium','high','xhigh')) {
                throw 'Nieprawidłowa moc rozumowania modelu (auto/none/low/medium/high/xhigh).'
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
function global:Write-FfAtomicJsonFile {
    param(
        [Parameter(Mandatory=$true)][string]$Path,
        [Parameter(Mandatory=$true)]$InputObject,
        [string]$BackupPrefix = 'commands-',
        [int]$Depth = 5
    )
    $directory = [IO.Path]::GetDirectoryName($Path)
    if (![IO.Directory]::Exists($directory)) { [void][IO.Directory]::CreateDirectory($directory) }
    $json = ConvertTo-Json -InputObject $InputObject -Depth $Depth
    $tmp = Join-Path $directory ('.' + $BackupPrefix + [guid]::NewGuid().ToString('N') + '.tmp')
    try {
        [IO.File]::WriteAllText($tmp, $json, (New-Object Text.UTF8Encoding($true)))
        if ([IO.File]::Exists($Path)) {
            $backup = Join-Path $directory ($BackupPrefix + [DateTime]::UtcNow.ToString('yyyyMMddHHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0,8) + '.bak')
            [IO.File]::Replace($tmp, $Path, $backup)
        } else {
            [IO.File]::Move($tmp, $Path)
        }
    } finally {
        if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) }
    }
}
function global:Save-FirefliesCommands {
    param([Parameter(Mandatory=$true)][string]$Path,[Parameter(Mandatory=$true)][object[]]$Commands)
    [void](Assert-FirefliesCommands $Commands)
    $normalized = @($Commands | ForEach-Object { ConvertTo-NormalizedFirefliesCommand $_ })
    Write-FfAtomicJsonFile -Path $Path -InputObject @($normalized) -BackupPrefix 'commands-' -Depth 5
}
function global:Get-DefaultFirefliesActionShortcuts {
    [pscustomobject]@{
        openCalendar = 'Ctrl+Alt+Shift+9'
        adhocFocus = 'Ctrl+Alt+Q'
        notionOnlyFocus = 'Ctrl+Alt+N'
        copyAnswer = 'Ctrl+Alt+K'
        refreshCapture = 'Ctrl+Alt+R'
        togglePin = 'Ctrl+Alt+P'
        openFull = 'Ctrl+Alt+F'
        clipboardAssist = 'Ctrl+Alt+V'
        # FF-125: three separate controls, global so they work in any card or text mode.
        stopAudio = 'Ctrl+Alt+Shift+S'
        pauseLive = 'Ctrl+Alt+Shift+P'
        muteAudio = 'Ctrl+Alt+Shift+M'
        mouseHookEnabled = $false
        mouseXButton1 = 'none'
        mouseXButton2 = 'none'
    }
}
function global:Get-FirefliesAllowedMouseActions {
    @('none', 'default_hint', 'adhoc_focus', 'refresh_capture', 'copy_answer', 'toggle_pin', 'open_full', 'clipboard_assist', 'stop_audio', 'pause_live', 'mute_audio', 'notion_only_focus')
}
function global:Get-FirefliesActionShortcutsPath {
    param([string]$CommandsPath = '')
    $dir = if (-not [string]::IsNullOrWhiteSpace($CommandsPath)) {
        [IO.Path]::GetDirectoryName($CommandsPath)
    } elseif (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
        Join-Path $env:LOCALAPPDATA 'FfAssistant-P0'
    } else {
        ''
    }
    if ([string]::IsNullOrWhiteSpace($dir)) { return 'action-shortcuts.json' }
    return (Join-Path $dir 'action-shortcuts.json')
}
function global:ConvertTo-NormalizedFirefliesActionShortcuts {
    param($Config)
    $defaults = Get-DefaultFirefliesActionShortcuts
    if ($null -eq $Config) { return $defaults }
    $allowedMouse = Get-FirefliesAllowedMouseActions
    $readKeyField = {
        param([string]$propName, [string]$fallback)
        $prop = $Config.PSObject.Properties[$propName]
        if ($null -eq $prop -or $null -eq $prop.Value) { return $fallback }
        return (ConvertTo-NormalizedFirefliesShortcut ([string]$prop.Value))
    }
    $readMouseField = {
        param([string]$propName)
        $prop = $Config.PSObject.Properties[$propName]
        if ($null -eq $prop -or $null -eq $prop.Value) { return 'none' }
        $v = ([string]$prop.Value).Trim().ToLowerInvariant()
        if ($v -in $allowedMouse) { return $v }
        return 'none'
    }
    $hookProp = $Config.PSObject.Properties['mouseHookEnabled']
    $hookEnabled = if ($null -ne $hookProp -and $hookProp.Value -is [bool]) { [bool]$hookProp.Value } else { $false }
    $calendarDefault = $defaults.openCalendar
    if (-not $Config.PSObject.Properties['openCalendar']) {
        $taken = @($Config.PSObject.Properties | Where-Object { $_.Value -ieq $calendarDefault })
        if ($taken.Count -gt 0) { $calendarDefault = '' }
    }
    $notionOnlyDefault = $defaults.notionOnlyFocus
    if (-not $Config.PSObject.Properties['notionOnlyFocus']) {
        $takenN = @($Config.PSObject.Properties | Where-Object { $_.Value -ieq $notionOnlyDefault })
        if ($takenN.Count -gt 0) { $notionOnlyDefault = '' }
    }
    [pscustomobject]@{
        openCalendar = (& $readKeyField 'openCalendar' $calendarDefault)
        adhocFocus = (& $readKeyField 'adhocFocus' $defaults.adhocFocus)
        notionOnlyFocus = (& $readKeyField 'notionOnlyFocus' $notionOnlyDefault)
        copyAnswer = (& $readKeyField 'copyAnswer' $defaults.copyAnswer)
        refreshCapture = (& $readKeyField 'refreshCapture' $defaults.refreshCapture)
        togglePin = (& $readKeyField 'togglePin' $defaults.togglePin)
        openFull = (& $readKeyField 'openFull' $defaults.openFull)
        clipboardAssist = (& $readKeyField 'clipboardAssist' $defaults.clipboardAssist)
        stopAudio = (& $readKeyField 'stopAudio' $defaults.stopAudio)
        pauseLive = (& $readKeyField 'pauseLive' $defaults.pauseLive)
        muteAudio = (& $readKeyField 'muteAudio' $defaults.muteAudio)
        mouseHookEnabled = $hookEnabled
        mouseXButton1 = (& $readMouseField 'mouseXButton1')
        mouseXButton2 = (& $readMouseField 'mouseXButton2')
    }
}
function global:Assert-FirefliesActionShortcuts {
    param(
        [Parameter(Mandatory=$true)]$ActionShortcuts,
        [object[]]$Commands = @()
    )
    $norm = ConvertTo-NormalizedFirefliesActionShortcuts $ActionShortcuts
    $seen = @{}
    if ($null -ne $Commands) {
        foreach ($c in $Commands) {
            if ($null -eq $c -or -not [bool]$c.Enabled) { continue }
            $cs = (ConvertTo-NormalizedFirefliesShortcut ([string]$c.Shortcut)).ToUpperInvariant()
            if ($cs) { $seen[$cs] = [string]$c.Name }
        }
    }
    $labels = [ordered]@{
        openCalendar = 'Kalendarz spotkan'
        adhocFocus = ('Fokus w' + [char]0x0142 + 'asnego pytania')
        notionOnlyFocus = 'Zapytaj tylko Notion'
        copyAnswer = ('Kopiuj odpowied' + [char]0x017A)
        refreshCapture = 'Pobierz aktualny fragment'
        togglePin = 'Przypnij / odepnij kart' + [char]0x0119
        openFull = 'Pe' + [char]0x0142 + 'ny wynik'
        clipboardAssist = 'Zaznaczony tekst / schowek'
        stopAudio = 'Zatrzymaj odczyt (audio)'
        pauseLive = 'Pauza / wzn' + [char]0x00F3 + 'w Live'
        muteAudio = 'Wycisz / w' + [char]0x0142 + [char]0x0105 + 'cz d' + [char]0x017A + 'wi' + [char]0x0119 + 'k'
    }
    foreach ($k in $labels.Keys) {
        $sc = [string]$norm.$k
        if ($sc) {
            if ($sc -notmatch '^Ctrl\+Alt\+(Shift\+)?(F([1-9]|1[0-9]|2[0-4])|[A-Z0-9])$') {
                throw ('Nieprawid' + [char]0x0142 + 'owy format skr' + [char]0x00F3 + 'tu akcji (' + $labels[$k] + '): ' + $sc)
            }
            $u = $sc.ToUpperInvariant()
            if ($seen.ContainsKey($u)) {
                throw ('Skr' + [char]0x00F3 + 't ' + $sc + ' jest ju' + [char]0x017C + ' przypisany do: ' + $seen[$u])
            }
            $seen[$u] = $labels[$k]
        }
    }
    return $true
}
function global:Read-FirefliesActionShortcuts {
    param([Parameter(Mandatory=$true)][string]$Path)
    if ([string]::IsNullOrWhiteSpace($Path) -or ![IO.File]::Exists($Path)) {
        return (Get-DefaultFirefliesActionShortcuts)
    }
    $raw = [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8)
    if ([string]::IsNullOrWhiteSpace($raw)) {
        return (Get-DefaultFirefliesActionShortcuts)
    }
    $parsed = ConvertFrom-Json -InputObject $raw
    $norm = ConvertTo-NormalizedFirefliesActionShortcuts $parsed
    [void](Assert-FirefliesActionShortcuts -ActionShortcuts $norm)
    return $norm
}
function global:Save-FirefliesActionShortcuts {
    param(
        [Parameter(Mandatory=$true)][string]$Path,
        [Parameter(Mandatory=$true)]$ActionShortcuts,
        [object[]]$Commands = @()
    )
    $norm = ConvertTo-NormalizedFirefliesActionShortcuts $ActionShortcuts
    [void](Assert-FirefliesActionShortcuts -ActionShortcuts $norm -Commands $Commands)
    Write-FfAtomicJsonFile -Path $Path -InputObject $norm -BackupPrefix 'action-shortcuts-' -Depth 4
}
function global:Read-FirefliesCommands {
    param([Parameter(Mandatory=$true)][string]$Path)
    if (![IO.File]::Exists($Path)) {
        return @(Get-DefaultFirefliesCommands | ForEach-Object { ConvertTo-NormalizedFirefliesCommand $_ })
    }
    $raw = [IO.File]::ReadAllText($Path,[Text.Encoding]::UTF8)
    $parsed=ConvertFrom-Json -InputObject $raw
    $listSource = if ($null -ne $parsed -and $null -ne $parsed.PSObject.Properties['commands']) { $parsed.commands } else { $parsed }
    $rawList = @($listSource | ForEach-Object { $_ })
    [void](Assert-FirefliesCommands $rawList)
    $migrated = @($rawList | ForEach-Object { ConvertTo-NormalizedFirefliesCommand $_ })
    return $migrated
}
function global:Get-FirefliesExportJson {
    param([Parameter(Mandatory=$true)][object[]]$Commands)
    [void](Assert-FirefliesCommands $Commands)
    $normalized = @($Commands | ForEach-Object { ConvertTo-NormalizedFirefliesCommand $_ })
    # Reject recognisable credentials and pasted transcript excerpts in Prompt/Metadata before touching destination.
    $credentialPattern = '(?i)(?:\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[A-Z0-9]{16}|ntn_[A-Za-z0-9]{20,}|secret_[A-Za-z0-9_-]{20,})\b|Bearer\s+[A-Za-z0-9._\-]{20,}|-----BEGIN\s+[A-Z ]*PRIVATE KEY-----)'
    $transcriptTimestampPattern = '(?m)^\s*\[?\d{1,2}:\d{2}(?::\d{2})?\]?\s+\S+:'
    $transcriptMultiSpeakerPattern = '(?ms)^\s*[A-Z\p{L}][\p{L}0-9 ._-]{1,30}:\s+\S+.*\r?\n\s*[A-Z\p{L}][\p{L}0-9 ._-]{1,30}:\s+\S+'
    foreach ($cmdItem in $normalized) {
        $promptText = [string]$cmdItem.Prompt
        if ($promptText -match $credentialPattern -or [string]$cmdItem.Name -match $credentialPattern) {
            throw 'Export blocked: a command appears to contain a credential or token.'
        }
        if ($promptText -match $transcriptTimestampPattern -or $promptText -match $transcriptMultiSpeakerPattern) {
            throw 'Export blocked: command prompt appears to contain raw transcript dialogue.'
        }
    }
    $json=ConvertTo-Json -InputObject @($normalized) -Depth 5
    if ($json -match $credentialPattern) { throw 'Export blocked: a command appears to contain a credential.' }
    return $json
}
function global:Export-FirefliesCommands {
    param([Parameter(Mandatory=$true)][string]$Path,[Parameter(Mandatory=$true)][object[]]$Commands)
    $json = Get-FirefliesExportJson -Commands $Commands
    $directory=[IO.Path]::GetDirectoryName($Path)
    if (![IO.Directory]::Exists($directory)) { [void][IO.Directory]::CreateDirectory($directory) }
    [IO.File]::WriteAllText($Path,$json,(New-Object Text.UTF8Encoding($true)))
}
function global:New-FirefliesExportPreviewWindow {
    param([Parameter(Mandatory=$true)][string]$Json)
    $window = New-Object System.Windows.Window
    $window.Title = 'Podgląd eksportu poleceń'
    $window.Width = 800; $window.Height = 600; $window.MinWidth = 480; $window.MinHeight = 360
    $window.WindowStartupLocation = 'CenterScreen'
    $panel = New-Object System.Windows.Controls.DockPanel
    $label = New-Object System.Windows.Controls.TextBlock
    $label.Text = 'Sprawdź całą zawartość. Instrukcje mogą zawierać dane poufne.'
    $label.Margin = '12,12,12,8'; $label.TextWrapping = 'Wrap'
    [System.Windows.Controls.DockPanel]::SetDock($label, 'Top'); [void]$panel.Children.Add($label)
    $buttons = New-Object System.Windows.Controls.StackPanel
    $buttons.Orientation = 'Horizontal'; $buttons.HorizontalAlignment = 'Right'; $buttons.Margin = '12,8,12,12'
    $cancel = New-Object System.Windows.Controls.Button
    $cancel.Content = 'Anuluj'; $cancel.MinWidth = 100; $cancel.Margin = '0,0,8,0'; $cancel.IsCancel = $true
    $cancel.Add_Click({ $window.DialogResult = $false }.GetNewClosure())
    $accept = New-Object System.Windows.Controls.Button
    $accept.Content = 'Zapisz eksport'; $accept.MinWidth = 120; $accept.IsDefault = $true
    $accept.Add_Click({ $window.DialogResult = $true }.GetNewClosure())
    [void]$buttons.Children.Add($cancel); [void]$buttons.Children.Add($accept)
    [System.Windows.Controls.DockPanel]::SetDock($buttons, 'Bottom'); [void]$panel.Children.Add($buttons)
    $text = New-Object System.Windows.Controls.TextBox
    $text.Text = $Json; $text.IsReadOnly = $true; $text.AcceptsReturn = $true; $text.TextWrapping = 'Wrap'
    $text.VerticalScrollBarVisibility = 'Auto'; $text.HorizontalScrollBarVisibility = 'Auto'; $text.Margin = '12,0,12,0'
    [void]$panel.Children.Add($text); $window.Content = $panel
    $window.Tag = [pscustomobject]@{ TextBox = $text; AcceptButton = $accept; CancelButton = $cancel }
    return $window
}
function global:Get-FirefliesWorkProfiles {
    param([object[]]$Commands = @())
    $seen = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
    $list = New-Object 'System.Collections.ArrayList'
    foreach ($seed in @('all', 'meeting', 'sales', 'delivery', 'executive')) {
        if ($seen.Add($seed)) { [void]$list.Add($seed) }
    }
    foreach ($c in @($Commands)) {
        if ($null -eq $c) { continue }
        $wp = ConvertTo-NormalizedFirefliesTag ([string]$c.WorkProfile) 'all'
        if ($seen.Add($wp)) { [void]$list.Add($wp) }
    }
    return @($list.ToArray())
}
function global:Get-FirefliesCommandCategories {
    param([object[]]$Commands = @())
    $seen = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
    $list = New-Object 'System.Collections.ArrayList'
    foreach ($seed in @('all', 'ogólne', 'podsumowanie', 'ryzyko', 'język', 'notion', 'ton')) {
        if ($seen.Add($seed)) { [void]$list.Add($seed) }
    }
    foreach ($c in @($Commands)) {
        if ($null -eq $c) { continue }
        $cat = ConvertTo-NormalizedFirefliesTag ([string]$c.Category) 'ogólne'
        if ($seen.Add($cat)) { [void]$list.Add($cat) }
    }
    return @($list.ToArray())
}
function global:Get-FirefliesFilteredCommands {
    param(
        [object[]]$Commands = @(),
        [string]$WorkProfile = 'all',
        [string]$Category = 'all',
        [bool]$FavoritesOnly = $false
    )
    $wp = (ConvertTo-NormalizedFirefliesTag $WorkProfile 'all').ToLowerInvariant()
    $cat = (ConvertTo-NormalizedFirefliesTag $Category 'all').ToLowerInvariant()
    $favs = New-Object System.Collections.ArrayList
    $rest = New-Object System.Collections.ArrayList
    foreach ($c in @($Commands)) {
        if ($null -eq $c) { continue }
        $norm = ConvertTo-NormalizedFirefliesCommand $c
        $cWp = $norm.WorkProfile.ToLowerInvariant()
        $cCat = $norm.Category.ToLowerInvariant()
        if ($wp -ne 'all' -and $cWp -ne 'all' -and $cWp -ne $wp) { continue }
        if ($cat -ne 'all' -and $cCat -ne $cat) { continue }
        if ($FavoritesOnly -and -not $norm.Favorite) { continue }
        if ($norm.Favorite) { [void]$favs.Add($norm) } else { [void]$rest.Add($norm) }
    }
    return @($favs.ToArray() + $rest.ToArray())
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
function global:Update-FfBudgetPricingValidity {
    param(
        [Parameter(Mandatory=$true)][string]$Path,
        [int]$ValidDays = 29,
        [datetime]$ReferenceUtc = [DateTime]::UtcNow
    )
    if (-not [IO.File]::Exists($Path)) { throw ('Brak pliku konfiguracji budżetu: ' + $Path) }
    $raw = [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8)
    $cfg = ConvertFrom-Json -InputObject $raw -ErrorAction Stop
    if ($null -eq $cfg -or $null -eq $cfg.pricing -or $null -eq $cfg.limits) {
        throw 'Niepoprawna struktura pliku konfiguracji budżetu.'
    }
    $daysClamped = [Math]::Max(1, [Math]::Min(30, $ValidDays))
    $todayStr = $ReferenceUtc.ToUniversalTime().ToString('yyyy-MM-dd')
    $untilStr = $ReferenceUtc.ToUniversalTime().Date.AddDays($daysClamped).ToString('yyyy-MM-dd')
    $cfg.pricing.updatedAt = $todayStr
    $cfg.pricing.validUntil = $untilStr
    if ($null -ne $cfg.PSObject.Properties['additionalPricing'] -and $null -ne $cfg.additionalPricing) {
        foreach ($item in @($cfg.additionalPricing)) {
            if ($null -ne $item) {
                $item.updatedAt = $todayStr
                $item.validUntil = $untilStr
            }
        }
    }
    Write-FfAtomicJsonFile -Path $Path -InputObject $cfg -BackupPrefix 'budget-pricing-' -Depth 6
    return [pscustomobject]@{ UpdatedAt = $todayStr; ValidUntil = $untilStr; Path = $Path }
}
function global:Initialize-FfUserBudgetConfig {
    param(
        [Parameter(Mandatory=$true)][string]$Root,
        [string]$ProfileRoot = ''
    )
    if ([string]$env:FF_P0_TECHNICAL -eq '1' -or [string]$env:FF_LIVE_BUDGET_PINNED -eq '1') {
        return [string]$env:FF_LIVE_BUDGET_FILE
    }
    $resolvedProfile = if (-not [string]::IsNullOrWhiteSpace($ProfileRoot)) {
        $ProfileRoot
    } elseif (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
        Join-Path $env:LOCALAPPDATA 'FfAssistant-P0'
    } else {
        Join-Path ([IO.Path]::GetTempPath()) 'FfAssistant-P0'
    }
    $currentEnvPath = [string]$env:FF_LIVE_BUDGET_FILE
    $normRoot = try { ([IO.Path]::GetFullPath($Root)).TrimEnd('\', '/') + '\' } catch { $Root.TrimEnd('\', '/') + '\' }
    if (-not [string]::IsNullOrWhiteSpace($currentEnvPath)) {
        $normEnv = try { [IO.Path]::GetFullPath($currentEnvPath) } catch { $currentEnvPath }
        if (-not $normEnv.StartsWith($normRoot, [StringComparison]::OrdinalIgnoreCase)) {
            return $currentEnvPath
        }
    }
    $defaultTpl = Join-Path $Root 'config\live-budget-default.json'
    $fallbackTpl = if (-not [string]::IsNullOrWhiteSpace($currentEnvPath) -and [IO.File]::Exists($currentEnvPath)) {
        $currentEnvPath
    } else {
        Join-Path $Root 'config\acceptance-budget-2026-12-23.json'
    }
    $templatePath = if ([IO.File]::Exists($defaultTpl)) { $defaultTpl } else { $fallbackTpl }
    if (-not [IO.File]::Exists($templatePath)) { return $currentEnvPath }

    $userBudgetPath = Join-Path $resolvedProfile 'live-budget.json'
    if (-not [IO.Directory]::Exists($resolvedProfile)) {
        [void][IO.Directory]::CreateDirectory($resolvedProfile)
    }
    if (-not [IO.File]::Exists($userBudgetPath)) {
        $tplObj = [IO.File]::ReadAllText($templatePath, [Text.Encoding]::UTF8) | ConvertFrom-Json -ErrorAction Stop
        Write-FfAtomicJsonFile -Path $userBudgetPath -InputObject $tplObj -BackupPrefix 'budget-init-' -Depth 6
    } else {
        try {
            $userCfg = [IO.File]::ReadAllText($userBudgetPath, [Text.Encoding]::UTF8) | ConvertFrom-Json -ErrorAction Stop
            $tplCfg = [IO.File]::ReadAllText($templatePath, [Text.Encoding]::UTF8) | ConvertFrom-Json -ErrorAction Stop
            $todayIso = [DateTime]::UtcNow.ToString('yyyy-MM-dd')
            $changed = $false
            if ($null -ne $userCfg.limits -and $null -ne $tplCfg.limits -and
                [int]$userCfg.limits.maxInputTokens -eq 16384 -and
                [int]$tplCfg.limits.maxInputTokens -gt 16384) {
                $userCfg.limits.maxInputTokens = [int]$tplCfg.limits.maxInputTokens
                $changed = $true
            }
            if ($null -ne $userCfg.pricing -and $null -ne $tplCfg.pricing -and
                [string]$tplCfg.pricing.updatedAt -le $todayIso -and
                [string]$tplCfg.pricing.validUntil -gt [string]$userCfg.pricing.validUntil) {
                $userCfg.pricing.updatedAt = [string]$tplCfg.pricing.updatedAt
                $userCfg.pricing.validUntil = [string]$tplCfg.pricing.validUntil
                $changed = $true
            }
            if ($null -ne $tplCfg.PSObject.Properties['additionalPricing'] -and $null -ne $tplCfg.additionalPricing) {
                $existingAdditional = @()
                if ($null -ne $userCfg.PSObject.Properties['additionalPricing'] -and $null -ne $userCfg.additionalPricing) {
                    $existingAdditional = @($userCfg.additionalPricing)
                }
                $byModel = @{}
                foreach ($item in $existingAdditional) {
                    if ($null -ne $item -and $item.modelId) { $byModel[[string]$item.modelId] = $item }
                }
                foreach ($tplItem in @($tplCfg.additionalPricing)) {
                    if ($null -eq $tplItem -or -not $tplItem.modelId) { continue }
                    $mid = [string]$tplItem.modelId
                    if (-not $byModel.ContainsKey($mid)) {
                        $existingAdditional += $tplItem
                        $changed = $true
                    } elseif ([string]$tplItem.updatedAt -le $todayIso -and [string]$tplItem.validUntil -gt [string]$byModel[$mid].validUntil) {
                        $byModel[$mid].updatedAt = [string]$tplItem.updatedAt
                        $byModel[$mid].validUntil = [string]$tplItem.validUntil
                        $changed = $true
                    }
                }
                if ($changed) {
                    $userCfg | Add-Member -NotePropertyName 'additionalPricing' -NotePropertyValue $existingAdditional -Force
                }
            }
            if ($changed) {
                Write-FfAtomicJsonFile -Path $userBudgetPath -InputObject $userCfg -BackupPrefix 'budget-sync-' -Depth 6
            }
        } catch {}
    }
    [Environment]::SetEnvironmentVariable('FF_LIVE_BUDGET_FILE', $userBudgetPath, 'Process')
    return $userBudgetPath
}
