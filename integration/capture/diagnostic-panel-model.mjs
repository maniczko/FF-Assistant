// A-41: Unified 10-probe privacy-safe diagnostic panel model.
// Combines the 5 core reliability.mjs probes (process, reader, ui, api, notion)
// with the 5 missing operational probes (fireflies, audio, budget, hotkeys, storage).
// Every emitted status and detailCode is strictly allowlisted; conversation text,
// audio device names, API keys and file paths are never stored or returned.

export const CORE_PROBE_IDS = Object.freeze(['process', 'reader', 'ui', 'api', 'notion']);
export const EXTRA_PROBE_IDS = Object.freeze(['fireflies', 'audio', 'budget', 'hotkeys', 'storage']);
export const PROBE_IDS = Object.freeze([...CORE_PROBE_IDS, ...EXTRA_PROBE_IDS]);

export const PROBE_LABELS = Object.freeze({
  process: 'Proces workera',
  reader: 'Czytnik transkrypcji',
  ui: 'Interfejs pulpitu',
  api: 'Usługa AI (API)',
  notion: 'Indeks Notion',
  fireflies: 'Fireflies Desktop',
  audio: 'Audio TTS',
  budget: 'Budżet i cennik',
  hotkeys: 'Skróty / USB-KVM',
  storage: 'Zapis lokalny i dziennik'
});

export const DEFAULT_STALE_MS = Object.freeze({
  process: 75000,
  ui: 75000,
  reader: 300000,
  api: 300000,
  notion: 300000,
  fireflies: 180000,
  audio: 300000,
  budget: 600000,
  hotkeys: 300000,
  storage: 300000
});

export const PROBE_DETAIL_ALLOWLIST = Object.freeze({
  process: Object.freeze(['ok', 'error', 'stale', 'unknown']),
  reader: Object.freeze(['ok', 'hung', 'error', 'stale', 'unknown']),
  ui: Object.freeze(['ok', 'error', 'stale', 'unknown']),
  api: Object.freeze(['ok', 'pending', 'error', 'stale', 'unknown']),
  notion: Object.freeze(['ok', 'error', 'stale', 'unknown']),
  fireflies: Object.freeze(['ok', 'hung', 'not_running', 'no_recording', 'layout_suspected', 'unknown']),
  audio: Object.freeze(['ready', 'muted', 'disconnected', 'opt_in_off', 'unknown']),
  budget: Object.freeze(['ok', 'warning', 'limit_reached', 'pricing_unavailable', 'unknown']),
  hotkeys: Object.freeze(['ok', 'reregistered', 'failed', 'unknown']),
  storage: Object.freeze(['ok', 'journal_pending', 'read_only', 'unknown'])
});

const DETAIL_SETS = Object.freeze(
  Object.fromEntries(Object.entries(PROBE_DETAIL_ALLOWLIST).map(([id, list]) => [id, new Set(list)]))
);

const ALLOWED_STATES = new Set(['idle', 'preparing', 'reading', 'approval', 'captured', 'generating', 'streaming']);
const ALLOWED_INCIDENT_CODES = new Set(
  ('capture_timeout capture_unavailable source_changed source_unconfirmed no_active_recording fireflies_hung ' +
   'fireflies_not_running restore_unconfirmed fireflies_layout_changed clipboard_not_restored focus_not_restored ' +
   'ai_timeout ai_unavailable ai_rate_limited network_error timeout api_timeout openai_timeout provider_error ' +
   'rate_limited connection_error stream_interrupted notion_unauthorized worker_restart repair other').split(' ')
);

function sanitizeDetail(probeId, rawValue) {
  const allowed = DETAIL_SETS[probeId];
  if (!allowed || typeof rawValue !== 'string') return 'unknown';
  const normalized = rawValue.trim().toLowerCase();
  return allowed.has(normalized) ? normalized : 'unknown';
}

function mapCoreStatus(probeId, detailCode) {
  if (detailCode === 'ok') return 'ok';
  if (detailCode === 'stale') return 'stale';
  if (detailCode === 'pending') return 'warn';
  if (detailCode === 'hung' || detailCode === 'error') return 'error';
  return 'unknown';
}

function mapExtraStatus(probeId, detailCode) {
  if (detailCode === 'unknown') return 'unknown';
  if (probeId === 'fireflies') {
    if (detailCode === 'ok') return 'ok';
    if (detailCode === 'no_recording') return 'warn';
    return 'error';
  }
  if (probeId === 'audio') {
    if (detailCode === 'ready' || detailCode === 'opt_in_off') return 'ok';
    if (detailCode === 'muted') return 'warn';
    return 'error';
  }
  if (probeId === 'budget') {
    if (detailCode === 'ok') return 'ok';
    if (detailCode === 'warning' || detailCode === 'pricing_unavailable') return 'warn';
    return 'error';
  }
  if (probeId === 'hotkeys') {
    if (detailCode === 'ok') return 'ok';
    if (detailCode === 'reregistered') return 'warn';
    return 'error';
  }
  if (probeId === 'storage') {
    if (detailCode === 'ok') return 'ok';
    if (detailCode === 'journal_pending') return 'warn';
    return 'error';
  }
  return 'unknown';
}

function boundedInt(value, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : null;
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function computeOverall(probes) {
  const counts = { ok: 0, warn: 0, error: 0, stale: 0, unknown: 0 };
  for (const probe of probes) {
    if (Object.hasOwn(counts, probe.status)) counts[probe.status] += 1;
  }
  let overall = 'unknown';
  if (counts.error > 0) overall = 'error';
  else if (counts.warn > 0 || counts.stale > 0) overall = 'warn';
  else if (counts.ok === probes.length) overall = 'ok';
  else if (counts.ok > 0) overall = 'partial';
  return { overall, counts };
}

function sanitizeReliabilityMeta(snap) {
  if (!snap || typeof snap !== 'object') {
    return {
      state: 'unknown',
      session: null,
      firstTextP50: null,
      firstTextP95: null,
      ramMB: null,
      growthPct: null,
      incidentCount: 0,
      recentIncidents: []
    };
  }
  const rawSession = snap.session && typeof snap.session === 'object' ? snap.session : null;
  const session = rawSession ? {
    completed: boundedInt(rawSession.completed) ?? 0,
    failed: boundedInt(rawSession.failed) ?? 0,
    retried: boundedInt(rawSession.retried) ?? 0,
    recovered: boundedInt(rawSession.recovered) ?? 0,
    cancelled: boundedInt(rawSession.cancelled) ?? 0,
    peakMB: boundedInt(rawSession.peakMB) ?? 0,
    longestGapMs: boundedInt(rawSession.longestGapMs) ?? 0
  } : null;
  const rawIncidents = Array.isArray(snap.incidents) ? snap.incidents : [];
  const recentIncidents = rawIncidents.slice(-10).map(item => ({
    at: boundedInt(item?.at) ?? 0,
    code: typeof item?.code === 'string' && ALLOWED_INCIDENT_CODES.has(item.code) ? item.code : 'other'
  }));
  return {
    state: typeof snap.state === 'string' && ALLOWED_STATES.has(snap.state) ? snap.state : 'unknown',
    session,
    firstTextP50: finiteNumber(snap.firstTextP50),
    firstTextP95: finiteNumber(snap.firstTextP95),
    ramMB: finiteNumber(snap.ramMB),
    growthPct: finiteNumber(snap.growthPct),
    incidentCount: rawIncidents.length,
    recentIncidents
  };
}

/**
 * Pure builder turning a reliability.snapshot() + extra probe signal map into
 * a unified, privacy-safe 10-probe diagnostic panel snapshot.
 */
export function buildDiagnosticSnapshot({
  reliabilitySnapshot = null,
  extraSignals = {},
  meta = {},
  nowMs = Date.now(),
  staleThresholds = DEFAULT_STALE_MS
} = {}) {
  const safeNow = Number.isFinite(nowMs) ? Math.floor(nowMs) : Date.now();
  const thresholds = { ...DEFAULT_STALE_MS, ...(staleThresholds || {}) };
  const coreComponents = reliabilitySnapshot?.components && typeof reliabilitySnapshot.components === 'object'
    ? reliabilitySnapshot.components
    : {};

  const probes = [];
  for (const id of CORE_PROBE_IDS) {
    const raw = coreComponents[id];
    const detailCode = sanitizeDetail(id, raw);
    const status = mapCoreStatus(id, detailCode);
    const explicitTs = extraSignals?.[id]?.updatedAtMs;
    const updatedAtMs = Number.isFinite(explicitTs) ? Math.floor(explicitTs) : null;
    const ageMs = updatedAtMs !== null ? Math.max(0, safeNow - updatedAtMs) : null;
    probes.push({
      id,
      label: PROBE_LABELS[id],
      status,
      detailCode,
      updatedAtMs,
      ageMs,
      staleAfterMs: thresholds[id],
      source: 'reliability'
    });
  }

  for (const id of EXTRA_PROBE_IDS) {
    const sig = extraSignals?.[id];
    const staleAfterMs = Number.isFinite(thresholds[id]) && thresholds[id] > 0 ? thresholds[id] : DEFAULT_STALE_MS[id];
    if (!sig || typeof sig !== 'object' || !Number.isFinite(sig.updatedAtMs)) {
      probes.push({
        id,
        label: PROBE_LABELS[id],
        status: 'unknown',
        detailCode: 'unknown',
        updatedAtMs: null,
        ageMs: null,
        staleAfterMs,
        source: 'extra_probe'
      });
      continue;
    }
    const updatedAtMs = Math.floor(sig.updatedAtMs);
    const ageMs = Math.max(0, safeNow - updatedAtMs);
    const detailCode = sanitizeDetail(id, sig.detailCode);
    const isStale = ageMs > staleAfterMs;
    const status = isStale ? 'stale' : mapExtraStatus(id, detailCode);
    probes.push({
      id,
      label: PROBE_LABELS[id],
      status,
      detailCode,
      updatedAtMs,
      ageMs,
      staleAfterMs,
      source: 'extra_probe'
    });
  }

  const { overall, counts } = computeOverall(probes);
  const byId = Object.fromEntries(probes.map(p => [p.id, p]));
  const reliability = sanitizeReliabilityMeta(reliabilitySnapshot);

  const budgetMeta = {
    pricingDaysLeft: boundedInt(meta?.budget?.pricingDaysLeft, { min: 0, max: 3650 }),
    limitReached: meta?.budget?.limitReached === true
  };
  const storageMeta = {
    journalPending: meta?.storage?.journalPending === true,
    writable: typeof meta?.storage?.writable === 'boolean' ? meta.storage.writable : null
  };

  return {
    schemaVersion: 1,
    generatedAtMs: safeNow,
    overall,
    counts,
    probes,
    byId,
    reliability,
    budgetMeta,
    storageMeta
  };
}

/**
 * Stateful tracker unifying reliability.mjs with the 5 extra A-41 probes.
 */
export function createDiagnosticPanel({
  reliability = null,
  now = Date.now,
  staleThresholds = DEFAULT_STALE_MS,
  forwardToReliability = false
} = {}) {
  const signals = new Map();
  const meta = {
    budget: { pricingDaysLeft: null, limitReached: false },
    storage: { journalPending: false, writable: null }
  };

  function record(probeId, detailCode) {
    if (!PROBE_IDS.includes(probeId)) return false;
    signals.set(probeId, {
      detailCode: sanitizeDetail(probeId, detailCode),
      updatedAtMs: Math.floor(now())
    });
    return true;
  }

  function setProbe(probeId, detailCode, extra = null) {
    if (!EXTRA_PROBE_IDS.includes(probeId)) return false;
    const clean = sanitizeDetail(probeId, detailCode);
    record(probeId, clean);
    if (probeId === 'budget' && extra && typeof extra === 'object') {
      meta.budget.pricingDaysLeft = boundedInt(extra.pricingDaysLeft, { min: 0, max: 3650 });
      meta.budget.limitReached = extra.limitReached === true || clean === 'limit_reached';
    } else if (probeId === 'budget') {
      meta.budget.limitReached = clean === 'limit_reached';
    }
    if (probeId === 'storage' && extra && typeof extra === 'object') {
      meta.storage.journalPending = extra.journalPending === true || clean === 'journal_pending';
      meta.storage.writable = typeof extra.writable === 'boolean' ? extra.writable : (clean === 'read_only' ? false : clean === 'ok' ? true : null);
    } else if (probeId === 'storage') {
      meta.storage.journalPending = clean === 'journal_pending';
      meta.storage.writable = clean === 'read_only' ? false : clean === 'ok' ? true : null;
    }
    return true;
  }

  function observe(event) {
    if (!event || typeof event !== 'object') return;
    if (forwardToReliability && reliability && typeof reliability.observe === 'function') {
      reliability.observe(event);
    }
    const type = event.type;
    if (type === 'health.sample') record('ui', 'ok');
    if (['notion.connection', 'notion.discovered', 'notion.written', 'notion.write_schema', 'notion.sync'].includes(type) && typeof event.ok === 'boolean') {
      record('notion', event.ok ? 'ok' : 'error');
    }
    if (type === 'hint.started') record('api', 'pending');
    if (type === 'hint.delta' || type === 'hint.ready') record('api', 'ok');

    // 1. Fireflies probe (passive observation + errors + capture result — never triggers active window open)
    if (type === 'desktop.passive') {
      const stateMap = {
        ready: 'ok',
        hung: 'hung',
        not_running: 'not_running',
        no_recording: 'no_recording',
        no_active_recording: 'no_recording',
        layout_suspected: 'layout_suspected',
        fireflies_layout_changed: 'layout_suspected'
      };
      setProbe('fireflies', stateMap[event.state] ?? 'unknown');
      record('reader', event.state === 'ready' ? 'ok' : event.state === 'hung' ? 'hung' : 'unknown');
    } else if (type === 'desktop.error') {
      const errMap = {
        fireflies_hung: 'hung',
        fireflies_not_running: 'not_running',
        no_active_recording: 'no_recording',
        fireflies_layout_changed: 'layout_suspected',
        transcript_tab_required: 'layout_suspected',
        multiple_windows: 'layout_suspected'
      };
      if (typeof event.code === 'string' && Object.hasOwn(errMap, event.code)) {
        setProbe('fireflies', errMap[event.code]);
      }
      if (typeof event.code === 'string' && /^(ai_|api_|network_|provider_|stream_)/.test(event.code)) {
        record('api', 'error');
      }
    } else if (type === 'capture' || type === 'desktop.captured') {
      if (event.ok !== false) {
        setProbe('fireflies', 'ok');
        record('reader', 'ok');
      }
    }

    // 2. Audio TTS probe (status only — ignores device names or private strings)
    if (type === 'audio.status' || type === 'audio.telemetry') {
      const raw = event.status ?? event.state ?? (event.optIn === false ? 'opt_in_off' : event.muted === true ? 'muted' : event.disconnected === true ? 'disconnected' : event.ready === true ? 'ready' : 'unknown');
      const map = {
        ready: 'ready',
        playing: 'ready',
        idle: 'ready',
        muted: 'muted',
        disconnected: 'disconnected',
        output_disconnected: 'disconnected',
        opt_in_off: 'opt_in_off',
        disabled: 'opt_in_off'
      };
      setProbe('audio', map[String(raw).toLowerCase()] ?? 'unknown');
    }

    // 3. Budget probe (pricingDaysLeft / limitReached only — ignores keys/tokens)
    if (type === 'budget.status') {
      let detail = typeof event.status === 'string' ? event.status : null;
      if (!detail) {
        if (event.pricingUnavailable === true || event.pricingDaysLeft === 0) detail = 'pricing_unavailable';
        else if (event.limitReached === true) detail = 'limit_reached';
        else if (event.warning === true || (Number.isSafeInteger(event.pricingDaysLeft) && event.pricingDaysLeft <= 7)) detail = 'warning';
        else if (event.ok === true || Number.isSafeInteger(event.pricingDaysLeft)) detail = 'ok';
        else detail = 'unknown';
      }
      setProbe('budget', detail, {
        pricingDaysLeft: event.pricingDaysLeft,
        limitReached: event.limitReached === true
      });
    }

    // 4. Hotkeys / USB-KVM probe (A-24)
    if (type === 'hotkeys.status') {
      const raw = event.status ?? event.state ?? (event.reregistered === true ? 'reregistered' : event.ok === true ? 'ok' : event.ok === false ? 'failed' : 'unknown');
      setProbe('hotkeys', String(raw).toLowerCase());
    }

    // 5. Storage / WAL journal probe
    if (type === 'storage.status') {
      let detail = typeof event.status === 'string' ? event.status : null;
      if (!detail) {
        if (event.writable === false) detail = 'read_only';
        else if (event.journalPending === true) detail = 'journal_pending';
        else if (event.writable === true) detail = 'ok';
        else detail = 'unknown';
      }
      setProbe('storage', detail, {
        journalPending: event.journalPending === true,
        writable: event.writable
      });
    }
  }

  function snapshot() {
    const reliabilitySnapshot = reliability && typeof reliability.snapshot === 'function' ? reliability.snapshot() : null;
    return buildDiagnosticSnapshot({
      reliabilitySnapshot,
      extraSignals: Object.fromEntries(signals.entries()),
      meta,
      nowMs: now(),
      staleThresholds
    });
  }

  return {
    observe,
    setProbe,
    snapshot,
    formatSummary: () => formatDiagnosticSummary(snapshot())
  };
}

const STATUS_BADGE = Object.freeze({
  ok: 'OK',
  warn: 'OSTRZEŻENIE',
  error: 'BŁĄD',
  stale: 'NIEAKTUALNE',
  unknown: 'NIEZNANY',
  partial: 'CZĘŚCIOWY'
});

/**
 * Formats a unified diagnostic snapshot into a concise Polish text/Markdown summary
 * suitable for WPF diagnostics dialog or offline reports (zero conversation data).
 */
export function formatDiagnosticSummary(snap) {
  const safe = snap && Array.isArray(snap.probes) ? snap : buildDiagnosticSnapshot();
  const lines = [
    `Panel diagnostyczny (A-41) · Stan ogólny: ${STATUS_BADGE[safe.overall] ?? 'NIEZNANY'} ` +
      `(OK: ${safe.counts.ok}, Ostrzeżenia: ${safe.counts.warn}, Błędy: ${safe.counts.error}, Nieaktualne: ${safe.counts.stale}, Nieznane: ${safe.counts.unknown})`,
    ''
  ];
  for (const probe of safe.probes) {
    const badge = STATUS_BADGE[probe.status] ?? 'NIEZNANY';
    const age = probe.ageMs !== null ? `${Math.round(probe.ageMs / 1000)} s` : 'brak pomiaru';
    lines.push(`- [${badge}] ${probe.label} (${probe.id}): kod=${probe.detailCode}, wiek=${age}`);
  }
  lines.push('');
  const rel = safe.reliability || {};
  const parts = [];
  if (rel.state && rel.state !== 'unknown') parts.push(`stan=${rel.state}`);
  if (rel.ramMB !== null && rel.ramMB !== undefined) parts.push(`RAM=${rel.ramMB} MB`);
  if (rel.firstTextP50 !== null && rel.firstTextP50 !== undefined) parts.push(`P50=${rel.firstTextP50} ms`);
  if (rel.firstTextP95 !== null && rel.firstTextP95 !== undefined) parts.push(`P95=${rel.firstTextP95} ms`);
  if (safe.budgetMeta?.pricingDaysLeft !== null && safe.budgetMeta?.pricingDaysLeft !== undefined) {
    parts.push(`cennik=${safe.budgetMeta.pricingDaysLeft} dni`);
  }
  parts.push(`incydenty=${rel.incidentCount ?? 0}`);
  lines.push(`Metryki pomocnicze: ${parts.join(' | ')}`);
  return lines.join('\n');
}
