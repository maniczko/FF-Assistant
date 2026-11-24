#requires -version 5.1
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'OpenAI.ps1')
$body=New-FirefliesApiBody -Instruction 'Przetłumacz na francuski' -InputText 'Zażółć gęślą jaźń.' | ConvertFrom-Json
if ($body.model -ne 'gpt-4.1-mini' -or $body.store -ne $false -or $body.input -cne 'Zażółć gęślą jaźń.') { throw 'Nieprawidłowa treść żądania.' }
'PASS model, store=false and Unicode'
$valid=[pscustomobject]@{status='completed';output=@([pscustomobject]@{type='message';content=@([pscustomobject]@{type='output_text';text='Bonjour, équipe !'})})}
if ((Get-FirefliesResponseText $valid) -cne 'Bonjour, équipe !') {throw 'Błędny wynik.'}
'PASS response parsing and Unicode'
$failed=$false;try { [void](Get-FirefliesResponseText ([pscustomobject]@{status='failed';output=@()})) } catch {$failed=$true}; if(!$failed){throw 'Nie wykryto błędu odpowiedzi.'};'PASS incomplete response rejected'
$failed=$false;try { [void](Get-FirefliesResponseText ([pscustomobject]@{status='completed';output=@()})) } catch {$failed=$true}; if(!$failed){throw 'Nie wykryto pustej odpowiedzi.'};'PASS empty response rejected'
$failed=$false;try { [void](New-FirefliesApiBody -Instruction 'test' -InputText ' ') } catch {$failed=$true}; if(!$failed){throw 'Nie wykryto pustego tekstu.'};'PASS empty input rejected'
