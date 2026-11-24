# FF-094 — kontrakt zdarzeń, sesji i korekt

## Domena

- `MeetingId`: aktywny transcriptId po autoryzacji Fireflies.
- `Chunk`: `meetingId`, `chunkId`, `text`, `speakerLabel?`, `startSeconds`, `endSeconds`, `revision` (lokalna, nie źródłowa).
- `LiveSession`: `meetingId`, status `idle|connecting|connected|disconnected|paused|stopped|error`, limit RAM, polityka usuwania bufora.
- `Trigger` (następny etap): `triggerType manual|semi|auto`, `commandId`, `sourceChunkIds`, `contextSnapshot`, `createdAtMonotonic`.
- `Hint` (następny etap): `jobId`, `shortAnswer`, `fullResultMarkdown`, `sourceChunkRevisionMap`, `stale`, `errorCode`.
- `AudioJob` (następny etap): `hintId`, `outputDeviceId`, `state queued|speaking|canceled|finished`, `startedAtMonotonic`.

## Zasady wejścia

Dokumentacja https://docs.fireflies.ai/realtime-api/event-schema wymienia `transcript_id`, `chunk_id`, `text`, `speaker_name`, `start_time`, `end_time`. Nie dostarcza `revision`, flagi `final`, ani gwarantowanego opóźnienia, więc ich nie inventujemy.

## Zasady stanu

1. Każdy event z innego `transcript_id` → odrzucenie bez utraty istniejącego bufora.
2. Niezmieniony event tego samego `chunk_id` → duplicate.
3. Zmieniony event tego samego `chunk_id` → update i lokalny revision++, nie doklejanie tekstu.
4. `snapshot()` zawiera wybrane fragmenty w porządku znacznika czasu, kopię tekstu, identyfikatory i rewizje.
5. `isSnapshotCurrent` porównuje rewizje i sekwencję zmian bufora (także nowe fragmenty), aby móc oznaczyć wygenerowany hint jako stale.
6. Reset spotkania zeruje stan w pamięci i unieważnia snapshoty.
7. MaxChunks chroni przed niekontrolowanym zużyciem RAM.
8. Dane rozmowy są w RAM; stdout wyświetla wyłącznie liczniki. Nie wywołuje API OpenAI.

## Ryzyka do rozwiązania

- Brak sekwencji/rewizji z Fireflies: korekta starsza w sieci może nadpisać nowszą. W spike obowiązuje **last received wins**; przed automatyką wykonać testy realnych eventów.
- Ostatni chunk może pozostawać nieostateczny; nie wyzwalać AI bez późniejszego TurnDetector.
- `snapshot.maxChars` rezygnuje z wcześniejszych fragmentów w całości zamiast obcinać słowa. Nie wolno ukrywać utraty kontekstu (`truncatedByBudget`).
- Czas `start_time/end_time` to czas względny w nagraniu, NIE zegar czasu rzeczywistego. Nie podawać opóźnienia od zakończenia wypowiedzi bez dodatkowego pomiaru synchronizacji.
- Pole mówcy nie jest wiarygodną identyfikacją osoby.
