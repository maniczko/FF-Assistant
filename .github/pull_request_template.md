## Powiązanie z Notion / Backlog (FF-142)

- **Zadania Backlog (`FF-XXX`):**
- **Wymagania (`REQ-XXX`):**
- **Gałąź i zakres zmiany:**

## Bramka jakości i bezpieczeństwa (D0–D6)

- [ ] `npm test` (w tym `verify-secrets.mjs`, `verify-ps-encodings.mjs`, `verify-sources.mjs`, `verify-artifacts.mjs`) zaliczone lokalnie i w GitHub Actions
- [ ] Brak tokenów API (`OPENAI_API_KEY`, `NOTION_API_KEY`, `FIREFLIES_API_KEY`), plików `.dpapi`, surowych transkrypcji ani zrzutów danych w repozytorium
- [ ] Oryginalne pliki baseline `legacy/v4-recovered-candidate` oraz `modules/live-copilot` SHA-256 nienaruszone
- [ ] Weryfikacja Windows PowerShell 5.1 (`ci/*.ps1`, `Preflight-Windows.ps1`, w tym selektory `FF-070`) przeszła dla dokładnego SHA
- [ ] Brak automatycznego merge do `main` bez jawnej akceptacji i sprawdzenia na Windows (E2E z prawdziwym Fireflies nie jest zastępowane przez CI)
