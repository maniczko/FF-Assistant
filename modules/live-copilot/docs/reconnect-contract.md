# FF-098 — polityka połączeń i wznowienia sesji

## Kontrakt zdarzeń i stanów

- `connecting`: klient rozpoczyna pierwsze połączenie; transkrypcja nie jest dostępna do przetwarzania.
- `connected`: **oba** zdarzenia `auth.success` i `connection.established` zostały potwierdzone; nie ma niezaakceptowanej luki; dopiero po otrzymaniu fragmentu `contextReady=true`.
- `reconnecting`: wystąpił `disconnect`, `connect_error`, `connection.error` albo przekroczony czas handshake; żadnej AI odpowiedzi na bazie starego bufora.
- `degraded`: połączenie po awarii wróciło, ale możliwe są utracone zdarzenia. W trybie bezpieczeństwa `safeSnapshot` pozostaje zablokowany do `acknowledgeGap()`; stary bufor jest czyszczony. Użytkownik musi zobaczyć komunikat o możliwej luce.
- `error/auth_failed`: błędne uprawnienia — brak retry, bufor wyczyszczony, wymagane naprawienie uprawnień poza aplikacją.
- `error/retries_exhausted`: przekroczono limit ponowień; brak ukrytego dalszego łączenia.
- `stopped`: zatrzymanie ręczne; wyłączenie timerów, socketu, bufora i przetwarzania.

## Parametry robocze

| Parametr | Wartość | Komentarz |
|---|---:|---|
| Handshake timeout | 10 s | Dotyczy obydwu zdarzeń: auth i established |
| Początkowy backoff | 500 ms | Wzrasta 2x; dla testów regulowany |
| Maksymalny backoff | 5000 ms | Sufit, nie gwarancja czasu powrotu |
| Liczba ponowień | 5 | Poza pierwszą próbą |
| Transkrypcja w RAM | do 500 chunków | Bez tekstu w logach |

Wersja 0.2 ma wykładniczy backoff z **jitter ±20%**, ograniczony sufitem 5000 ms. W testach wstrzykiwany jest deterministyczny generator losowy; realny klient korzysta z Math.random. Mechanizm backfill wymaga dalszych decyzji i testu po realnym połączeniu. Transport Socket.IO ma własny heartbeat; **nie** używamy ciszy w rozmowie jako dowodu awarii. Eventy beta mogą nie zawierać gwarancji kompletności; nie twierdzimy, że odzyskaliśmy fragmenty po rozłączeniu.

## Bezpieczeństwo

- Tryb `live` wymaga `--consent` oraz osobnego klucza Fireflies i identyfikatora aktywnej transkrypcji podanych przez środowisko użytkownika.
- `auth.failed` kończy próby; nie powtarzać niepoprawnego tokenu, nie wyświetlać payloadu błędu.
- Wszystkie logi są wyłącznie metadanymi (`status`, kody błędów, liczniki, czas lokalny), bez głosu/tekstu transkrypcji oraz sekretów.
- Po utracie ciągłości stare fragmenty są kasowane i nie zostaną użyte jako bieżący kontekst.
- `safeSnapshot()` nie udostępnia kontekstu, jeżeli brak pełnego handshake, jeśli jest luka lub bufor jest pusty.
- Obecny CLI w trybie Live **tylko monitoruje zdarzenia i stan**; nie ma widżetu do zatwierdzania luki. Samo API `acknowledgeGap()` jest gotowe do integracji z WPF w następnym etapie.

## Testy i ograniczenia

- Kontrolowane testy z FakeSocket: fail/auth/disconnect/retry/backoff/handshake timeout/duplikaty/gap/Stop.
- Nie zweryfikowano na prawdziwym koncie ani rzeczywistych warunkach sieciowych.
- Brak oficjalnego eventu finalizacji wypowiedzi i brak źródłowej rewizji (`revision`); nie podejmować automatycznej decyzji o końcu pytania wyłącznie na podstawie transportu.
- Faza następna: FF-092 realna dostępność, FF-093 baseline, FF-096 aktywne spotkania, FF-100 gate L0.
