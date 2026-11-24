#requires -version 5.1
function New-FirefliesApiBody {
    param([Parameter(Mandatory=$true)][string]$Instruction,[Parameter(Mandatory=$true)][string]$InputText)
    if ([string]::IsNullOrWhiteSpace($InputText)) { throw 'Tekst do przetworzenia jest pusty.' }
    if ([string]::IsNullOrWhiteSpace($Instruction)) { throw 'Brakuje instrukcji polecenia.' }
    $prefix='Popraw tekst z dyktowania. Zachowaj znaczenie, nazwy własne, systemy, daty i liczby. Uwzględnij kontekst IT, ERP, Dynamics 365, finansów i logistyki. Nie dodawaj faktów. Zwróć wyłącznie gotowy tekst. '
    return @{model='gpt-4.1-mini';store=$false;instructions=($prefix+$Instruction);input=$InputText} | ConvertTo-Json -Depth 8 -Compress
}
function Get-FirefliesResponseText {
    param([Parameter(Mandatory=$true)]$Response)
    if ($Response.status -ne 'completed') { throw 'OpenAI nie zakończyło odpowiedzi.' }
    $texts=@($Response.output | Where-Object { $_.type -eq 'message' } | ForEach-Object { $_.content } | Where-Object { $_.type -eq 'output_text' } | ForEach-Object { $_.text })
    $text=($texts -join "`r`n").Trim()
    if ([string]::IsNullOrWhiteSpace($text)) { throw 'OpenAI nie zwróciło gotowego tekstu.' }
    return $text
}
function Invoke-FirefliesOpenAI {
    param([Parameter(Mandatory=$true)][string]$Instruction,[Parameter(Mandatory=$true)][string]$InputText,[ValidateRange(1,120)][int]$TimeoutSeconds=60)
    $json=New-FirefliesApiBody -Instruction $Instruction -InputText $InputText
    $key=[Environment]::GetEnvironmentVariable('OPENAI_API_KEY','User')
    if ([string]::IsNullOrWhiteSpace($key)) { throw 'Nie znaleziono zmiennej użytkownika OPENAI_API_KEY.' }
    try {
        [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12
        try { $response=Invoke-RestMethod -Uri 'https://api.openai.com/v1/responses' -Method Post -Headers @{Authorization=('Bearer '+$key)} -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($json)) -TimeoutSec $TimeoutSeconds }
        catch {
            $status='brak odpowiedzi'
            if ($_.Exception.Response) { try { $status=[string][int]$_.Exception.Response.StatusCode } catch {} }
            throw "Nie udało się otrzymać odpowiedzi OpenAI (HTTP: $status). Tekst w schowku nie został zastąpiony."
        }
        return Get-FirefliesResponseText -Response $response
    } finally { $key=$null }
}
