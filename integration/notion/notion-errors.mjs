/**
 * Unified Notion Error Taxonomy, Safe Single-Flight Retry Guard, and 4 Quick Question Pills.
 */

export const NOTION_QUICK_PILLS = Object.freeze([
  Object.freeze({
    id: 'latest_meeting',
    label: 'Ostatnie spotkanie',
    notionMode: 'auto',
    query: 'Kiedy było ostatnie spotkanie z tym klientem i jakie były 3 kluczowe ustalenia?'
  }),
  Object.freeze({
    id: 'open_tasks',
    label: 'Otwarte zadania',
    notionMode: 'tasks',
    query: 'Jakie są otwarte zadania i zobowiązania z terminami dla tego klienta?'
  }),
  Object.freeze({
    id: 'prices_dates',
    label: 'Ceny i terminy',
    notionMode: 'decisions',
    query: 'Jakie kwoty, ceny i terminy zostały ustalone w historii tego klienta?'
  }),
  Object.freeze({
    id: 'risks_blockers',
    label: 'Ryzyka i blokery',
    notionMode: 'risks',
    query: 'Jakie są otwarte ryzyka, blokery i niepotwierdzone kwestie u tego klienta?'
  })
]);

export function mapNotionError(code, { retryAfterSec = 0 } = {}) {
  const c = String(code || '').trim();
  const wait = Number.isFinite(Number(retryAfterSec)) && Number(retryAfterSec) > 0 ? Math.ceil(Number(retryAfterSec)) : 0;
  const map = {
    notion_unauthorized: {
      userMessage: 'Token Notion został odrzucony (401). Odśwież klucz integracji w Ustawieniach.',
      actionId: 'open_notion_settings',
      actionLabel: 'Ustawienia Notion',
      canRetry: false
    },
    notion_token_required: {
      userMessage: 'Brak tokenu Notion. Dodaj token w Ustawieniach, aby korzystać z bazy wiedzy.',
      actionId: 'open_notion_settings',
      actionLabel: 'Dodaj token Notion',
      canRetry: false
    },
    notion_forbidden: {
      userMessage: 'Integracja Notion nie ma dostępu (403) do wybranej strony lub bazy.',
      actionId: 'open_notion_settings',
      actionLabel: 'Sprawdź uprawnienia',
      canRetry: false
    },
    notion_no_sources: {
      userMessage: 'Nie wybrano żadnych źródeł Notion. Zaznacz bazy/strony w zakładce Wiedza.',
      actionId: 'open_notion_sources',
      actionLabel: 'Wybierz źródła',
      canRetry: false
    },
    notion_rate_limited: {
      userMessage: wait > 0
        ? `Limit zapytań Notion (429). Odczekaj ${wait} s i kliknij Ponów.`
        : 'Limit zapytań Notion (429). Odczekaj chwilę i kliknij Ponów.',
      actionId: 'retry_last_query',
      actionLabel: 'Ponów',
      canRetry: true
    },
    notion_timeout: {
      userMessage: 'Przekroczono czas odpowiedzi Notion. Wpisane pytanie zostało zachowane — możesz ponowić.',
      actionId: 'retry_last_query',
      actionLabel: 'Ponów',
      canRetry: true
    },
    client_ambiguous: {
      userMessage: 'Wykryto niejednoznacznego klienta — wybierz właściwego klienta przed wysłaniem pytania.',
      actionId: 'pick_client',
      actionLabel: 'Wybierz klienta',
      canRetry: false
    },
    stale_notion_index: {
      userMessage: 'Indeks lub przypięty klient zmienił się w trakcie zapytania. Kliknij Ponów.',
      actionId: 'retry_last_query',
      actionLabel: 'Ponów',
      canRetry: true
    },
    fireflies_unavailable: {
      userMessage: 'Brak aktywnego odczytu Fireflies. Możesz przełączyć widżet na tryb „Tylko Notion” i ponowić.',
      actionId: 'switch_notion_only',
      actionLabel: 'Użyj Tylko Notion',
      canRetry: true
    },
    cancelled: {
      userMessage: 'Zapytanie anulowane. Wpisane pytanie zostało zachowane.',
      actionId: 'retry_last_query',
      actionLabel: 'Ponów',
      canRetry: true
    }
  };
  const def = map[c] || {
    userMessage: 'Wystąpił błąd zapytania Notion. Pytanie zostało zachowane — możesz ponowić raz.',
    actionId: 'retry_last_query',
    actionLabel: 'Ponów',
    canRetry: true
  };
  return Object.freeze({
    code: c || 'notion_unavailable',
    ...def,
    retryAfterSec: wait,
    preserveInput: true,
    autoRetry: false
  });
}

export function createSingleFlightRetryGuard() {
  let active = false;
  let retryCount = 0;

  async function runOnce(fn) {
    if (active) {
      return Object.freeze({ ok: false, blocked: true, reason: 'retry_in_flight' });
    }
    active = true;
    retryCount++;
    try {
      const value = await fn();
      return Object.freeze({ ok: true, blocked: false, value, retryCount });
    } finally {
      active = false;
    }
  }

  return {
    runOnce,
    isActive: () => active,
    getRetryCount: () => retryCount
  };
}
