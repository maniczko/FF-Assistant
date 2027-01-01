/**
 * Local $0.00 Live Contradiction Detector (Transcript vs Approved Notion Decisions).
 * Compares amounts, dates, and polarity between recent live speech and client-isolated
 * Notion decision snippets. Zero OpenAI calls, strict client isolation, per-topic cooldown.
 */
import { foldDiacritics, tokenizeText } from './knowledge-index.mjs';

const MONTH_MAP = Object.freeze({
  stycznia: '01', styczen: '01', january: '01', jan: '01',
  lutego: '02', luty: '02', february: '02', feb: '02',
  marca: '03', marzec: '03', march: '03', mar: '03',
  kwietnia: '04', kwiecien: '04', april: '04', apr: '04',
  maja: '05', maj: '05', may: '05',
  czerwca: '06', czerwiec: '06', june: '06', jun: '06',
  lipca: '07', lipiec: '07', july: '07', jul: '07',
  sierpnia: '08', sierpien: '08', august: '08', aug: '08',
  wrzesnia: '09', wrzesien: '09', september: '09', sep: '09',
  pazdziernika: '10', pazdziernik: '10', october: '10', oct: '10',
  listopada: '11', listopad: '11', november: '11', nov: '11',
  grudnia: '12', grudzien: '12', december: '12', dec: '12'
});

const POSITIVE_POLARITY_RE = /\b(zatwierdzon\w*|zaakceptowan\w*|uzgodnion\w*|approved|accepted|confirmed|go\b)\b/i;
const NEGATIVE_POLARITY_RE = /\b(wstrzyman\w*|anulowan\w*|odrzuc\w*|nie\s+akceptuj\w*|nie\s+zatwierdz\w*|rejected|cancelled|paused|no[\s-]go|blocked)\b/i;

function extractNormalizedAmounts(text) {
  const s = foldDiacritics(text);
  const out = new Set();
  const re = /\b(\d[\d\s.,]{0,12})\s*(tys\.?|tysiecy|k|mln|pln|eur|usd|zl|zlotych|%)\b/gi;
  let m;
  while ((m = re.exec(s)) !== null) {
    let num = Number(m[1].replace(/\s+/g, '').replace(',', '.'));
    if (!Number.isFinite(num)) continue;
    const unit = m[2].toLowerCase().replace('.', '');
    if (unit === 'tys' || unit === 'tysiecy' || unit === 'k') num *= 1000;
    else if (unit === 'mln') num *= 1000000;
    const normUnit = unit === '%' ? '%' : (unit === 'eur' ? 'eur' : (unit === 'usd' ? 'usd' : 'money'));
    out.add(`${Math.round(num)}:${normUnit}`);
  }
  return out;
}

function extractNormalizedDates(text) {
  const s = foldDiacritics(text);
  const out = new Set();
  for (const iso of s.match(/\b\d{4}-\d{2}-\d{2}\b/g) || []) {
    out.add(iso.slice(5)); // MM-DD for cross-format comparison
  }
  const dayMonthRe = /\b(\d{1,2})\s+(stycznia|styczen|lutego|luty|marca|marzec|kwietnia|kwiecien|maja|maj|czerwca|czerwiec|lipca|lipiec|sierpnia|sierpien|wrzesnia|wrzesien|pazdziernika|pazdziernik|listopada|listopad|grudnia|grudzien|january|february|march|april|may|june|july|august|september|october|november|december)\b/gi;
  let m;
  while ((m = dayMonthRe.exec(s)) !== null) {
    const day = String(Number(m[1])).padStart(2, '0');
    const mon = MONTH_MAP[m[2].toLowerCase()];
    if (mon) out.add(`${mon}-${day}`);
  }
  return out;
}

function detectPolarity(text) {
  const s = foldDiacritics(text);
  const neg = NEGATIVE_POLARITY_RE.test(s);
  const pos = POSITIVE_POLARITY_RE.test(s);
  if (neg && !pos) return 'negative';
  if (pos && !neg) return 'positive';
  return 'neutral';
}

export function createLiveContradictionDetector({ cooldownMs = 60000, now = () => Date.now() } = {}) {
  const lastAlertByTopic = new Map();

  function evaluate({ transcriptWindow = '', activeClient = '', notionSnippets = [], optIn = true } = {}) {
    if (!optIn) return Object.freeze({ ok: true, alerts: Object.freeze([]), skippedReason: 'opt_in_disabled' });
    const clientNorm = String(activeClient || '').trim().toLowerCase();
    if (!clientNorm) return Object.freeze({ ok: true, alerts: Object.freeze([]), skippedReason: 'no_active_client' });
    const speech = String(transcriptWindow || '').trim();
    if (speech.length < 8 || !Array.isArray(notionSnippets) || notionSnippets.length === 0) {
      return Object.freeze({ ok: true, alerts: Object.freeze([]), skippedReason: null });
    }

    const speechTokens = new Set(tokenizeText(speech).filter(t => !t.startsWith('_c') && t.length >= 3));
    const speechAmounts = extractNormalizedAmounts(speech);
    const speechDates = extractNormalizedDates(speech);
    const speechPolarity = detectPolarity(speech);
    const tNow = now();
    const alerts = [];

    for (let i = 0; i < notionSnippets.length; i++) {
      const sn = notionSnippets[i];
      if (!sn || String(sn.client || '').trim().toLowerCase() !== clientNorm) continue;
      if (sn.evidenceKind && sn.evidenceKind !== 'decision' && sn.evidenceKind !== 'property_metadata') continue;

      const noteText = `${sn.title || ''} ${sn.excerpt || ''}`;
      const noteTokens = new Set(tokenizeText(noteText).filter(t => !t.startsWith('_c') && t.length >= 3));
      const shared = [];
      for (const tok of speechTokens) {
        if (noteTokens.has(tok)) shared.push(tok);
      }
      if (shared.length < 2) continue;

      const noteAmounts = extractNormalizedAmounts(noteText);
      const noteDates = extractNormalizedDates(noteText);
      const notePolarity = detectPolarity(noteText);

      let reason = null;
      let detail = '';
      if (speechAmounts.size > 0 && noteAmounts.size > 0 && ![...speechAmounts].some(a => noteAmounts.has(a))) {
        reason = 'amount_contradiction';
        detail = `Rozmowa: ${[...speechAmounts].join(', ')} vs Notion: ${[...noteAmounts].join(', ')}`;
      } else if (speechDates.size > 0 && noteDates.size > 0 && ![...speechDates].some(d => noteDates.has(d))) {
        reason = 'date_contradiction';
        detail = `Rozmowa: ${[...speechDates].join(', ')} vs Notion: ${[...noteDates].join(', ')}`;
      } else if (speechPolarity !== 'neutral' && notePolarity !== 'neutral' && speechPolarity !== notePolarity) {
        reason = 'decision_polarity_contradiction';
        detail = `Rozmowa: ${speechPolarity} vs Notion: ${notePolarity}`;
      }
      if (!reason) continue;

      const topicKey = `${clientNorm}|${reason}|${sn.url || sn.title || shared.slice(0, 2).sort().join(',')}`;
      const lastAt = lastAlertByTopic.get(topicKey) || 0;
      if (cooldownMs > 0 && (tNow - lastAt) < cooldownMs) continue;
      lastAlertByTopic.set(topicKey, tNow);

      alerts.push(Object.freeze({
        ref: `N${i + 1}`,
        reason,
        detail,
        client: sn.client,
        title: sn.title || 'Notatka Notion',
        meetingDate: sn.meetingDate || null,
        url: sn.url || '',
        topicHints: Object.freeze(shared.slice(0, 4))
      }));
    }

    return Object.freeze({ ok: true, alerts: Object.freeze(alerts), skippedReason: null });
  }

  return {
    evaluate,
    resetCooldowns: () => lastAlertByTopic.clear()
  };
}
