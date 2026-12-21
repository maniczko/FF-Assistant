#requires -Version 5.1
# Executive Speaking command templates aligned with Executive Coach curriculum:
# BLUF, SCQA + "So what?", PREP, Bridging, Bad News Escalation, and Technical-to-Business translation.
function global:Get-FfExecutiveCommandTemplates {
    @(
        [pscustomobject]@{
            Id = 'exec-bluf-30s'
            Name = ('Executive: BLUF 30 s (Zarz' + [char]0x0105 + 'd / Decyzja)')
            Prompt = ('Przekszta' + [char]0x0142 + [char]0x0107 + ' bie' + [char]0x017C + [char]0x0105 + 'cy temat w wypowied' + [char]0x017A + ' typu BLUF gotow' + [char]0x0105 + ' na zarz' + [char]0x0105 + 'd (maks. 30 s m' + [char]0x00F3 + 'wienia): 1) jednoznaczna rekomendacja w pierwszym zdaniu, 2) maksymalnie trzy argumenty lub liczby z kontekstem, 3) konkretna pro' + [char]0x015B + 'ba o decyzj' + [char]0x0119 + '. Bez os' + [char]0x0142 + 'abiaczy (wydaje mi si' + [char]0x0119 + ', mo' + [char]0x017C + 'e, troch' + [char]0x0119 + ') i bez zgadywania danych spoza ' + [char]0x017A + 'r' + [char]0x00F3 + 'd' + [char]0x0142 + 'a.')
            Shortcut = ''
            Enabled = $false
            Profile = 'short'
            OutputMode = 'both'
            Language = 'auto'
            Style = 'structured'
            Length = 'brief'
            Role = 'service-manager'
            Model = ''
            ReasoningEffort = 'auto'
            TriggerMode = 'manual'
            AutoCopy = $false
            AutoHideSeconds = 18
            UseNotion = $false
            NotionMode = 'auto'
            NotionLimit = 5
            WorkProfile = 'zarzad'
            Category = 'executive'
            Favorite = $true
        },
        [pscustomobject]@{
            Id = 'exec-scqa'
            Name = 'Executive: Struktura SCQA + So what?'
            Prompt = ('U' + [char]0x0142 + [char]0x00F3 + [char]0x017C + ' rekomendacj' + [char]0x0119 + ' w strukturze piramidy SCQA (Sytuacja -> Komplikacja -> Pytanie -> Odpowied' + [char]0x017A + ') wy' + [char]0x0142 + [char]0x0105 + 'cznie na podstawie rozmowy. Dodaj punkt „So what?” (co z tego wynika dla biznesu/klienta/bud' + [char]0x017C + 'etu), ryzyka oraz konkretn' + [char]0x0105 + ' decyzj' + [char]0x0119 + ' do podj' + [char]0x0119 + 'cia.')
            Shortcut = ''
            Enabled = $false
            Profile = 'extended'
            OutputMode = 'both'
            Language = 'auto'
            Style = 'structured'
            Length = 'standard'
            Role = 'pm-sm'
            Model = ''
            ReasoningEffort = 'auto'
            TriggerMode = 'manual'
            AutoCopy = $false
            AutoHideSeconds = 20
            UseNotion = $false
            NotionMode = 'auto'
            NotionLimit = 5
            WorkProfile = 'zarzad'
            Category = 'executive'
            Favorite = $false
        },
        [pscustomobject]@{
            Id = 'exec-prep'
            Name = 'Executive: Odpowied' + [char]0x017A + ' ad hoc (PREP)'
            Prompt = ('Przygotuj szybk' + [char]0x0105 + ' odpowied' + [char]0x017A + ' bez przygotowania w formule PREP: Teza (stanowcza) -> Pow' + [char]0x00F3 + 'd -> Przyk' + [char]0x0142 + 'ad lub fakt z rozmowy -> Teza ko' + [char]0x0144 + 'cowa. Kr' + [char]0x00F3 + 'tkie zdania, jedna my' + [char]0x015B + 'l na zdanie, j' + [char]0x0119 + 'zyk odpowiedzialno' + [char]0x015B + 'ci.')
            Shortcut = ''
            Enabled = $false
            Profile = 'short'
            OutputMode = 'widget'
            Language = 'auto'
            Style = 'plain'
            Length = 'brief'
            Role = 'auto'
            Model = ''
            ReasoningEffort = 'auto'
            TriggerMode = 'manual'
            AutoCopy = $false
            AutoHideSeconds = 16
            UseNotion = $false
            NotionMode = 'auto'
            NotionLimit = 5
            WorkProfile = 'all'
            Category = 'executive'
            Favorite = $false
        },
        [pscustomobject]@{
            Id = 'exec-bridging'
            Name = 'Executive: Trudne pytanie (Bridging)'
            Prompt = ('Zaproponuj odpowied' + [char]0x017A + ' na ostatnie trudne lub krytyczne pytanie technik' + [char]0x0105 + ' Bridging: 1) spokojnie uznaj pytanie bez obrony, 2) odpowiedz kr' + [char]0x00F3 + 'tko (je' + [char]0x015B + 'li brakuje liczby w rozmowie, zaproponuj: „Nie mam tej liczby przy sobie; dostarcz' + [char]0x0119 + ' j' + [char]0x0105 + ' do [terminu]”), 3) wr' + [char]0x00F3 + [char]0x0107 + ' do g' + [char]0x0142 + [char]0x00F3 + 'wnego przekazu i kolejnego kroku.')
            Shortcut = ''
            Enabled = $false
            Profile = 'short'
            OutputMode = 'widget'
            Language = 'auto'
            Style = 'plain'
            Length = 'brief'
            Role = 'service-manager'
            Model = ''
            ReasoningEffort = 'auto'
            TriggerMode = 'manual'
            AutoCopy = $false
            AutoHideSeconds = 16
            UseNotion = $false
            NotionMode = 'auto'
            NotionLimit = 5
            WorkProfile = 'klient'
            Category = 'executive'
            Favorite = $false
        },
        [pscustomobject]@{
            Id = 'exec-bad-news'
            Name = 'Executive: Z' + [char]0x0142 + 'a wiadomo' + [char]0x015B + [char]0x0107 + ' / Eskalacja (60 s)'
            Prompt = ('Sformu' + [char]0x0142 + 'uj komunikat o awarii, op' + [char]0x00F3 + [char]0x017A + 'nieniu lub eskalacji w 60 sekund: Fakty (j' + [char]0x0119 + 'zykiem biznesowym zamiast ' + [char]0x017C + 'argonu IT) -> Wp' + [char]0x0142 + 'yw na klienta/SLA/kontrakt -> Podj' + [char]0x0119 + 'te dzia' + [char]0x0142 + 'ania -> Kolejny krok i termin. Zero nadmiernych przeprosin i zero zrzucania winy.')
            Shortcut = ''
            Enabled = $false
            Profile = 'extended'
            OutputMode = 'both'
            Language = 'auto'
            Style = 'structured'
            Length = 'standard'
            Role = 'service-manager'
            Model = ''
            ReasoningEffort = 'auto'
            TriggerMode = 'manual'
            AutoCopy = $false
            AutoHideSeconds = 20
            UseNotion = $false
            NotionMode = 'auto'
            NotionLimit = 5
            WorkProfile = 'klient'
            Category = 'executive'
            Favorite = $false
        }
    )
}
