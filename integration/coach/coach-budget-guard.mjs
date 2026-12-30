/**
 * Executive Communication Coach Cost Guard & Shared $10 Prepaid Wallet Manager
 * Implements REQ-VC11, REQ-VC23, FF-233, FF-238 without altering Live P0 LiveBudgetGuard.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ONE_MILLION = 1_000_000;
const MICROS_PER_USD = 1_000_000;
const STALE_LOCK_MS = 15_000;

function sha256(value) {
  return crypto.createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex');
}

function toMicros(usd) {
  const n = Number(usd);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n * MICROS_PER_USD);
}

function fromMicros(micros) {
  return Number((Math.max(0, Number(micros) || 0) / MICROS_PER_USD).toFixed(6));
}

function parseIsoDay(isoDate) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || '').trim());
  if (!m) return null;
  const d = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function utcDay(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

function utcMonth(now = new Date()) {
  return now.toISOString().slice(0, 7);
}

export function validateCoachBudgetConfig(input, { today = utcDay() } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw Error('invalid_coach_budget_config');
  }
  if (String(input.currency || '').toUpperCase() !== 'USD') {
    throw Error('invalid_coach_currency');
  }
  const source = String(input.source || '').trim();
  if (!/^https:\/\/\S+$/i.test(source)) {
    throw Error('invalid_coach_pricing_source');
  }

  const updatedDay = parseIsoDay(input.updatedAt);
  const validUntilDay = parseIsoDay(input.validUntil);
  const todayDay = parseIsoDay(today);
  if (!updatedDay || !validUntilDay || !todayDay) {
    throw Error('invalid_coach_pricing_dates');
  }
  const maxSpanMs = 30 * 86_400_000;
  if (validUntilDay.getTime() < updatedDay.getTime() || (validUntilDay.getTime() - updatedDay.getTime()) > maxSpanMs) {
    throw Error('invalid_coach_pricing_span');
  }
  if (validUntilDay.getTime() < todayDay.getTime()) {
    throw Error('coach_pricing_expired');
  }

  const wallet = input.wallet || {};
  const limits = input.limits || {};
  const defaults = input.defaults || {};
  const models = input.models || {};

  const initialBalanceUsd = Number(wallet.initialBalanceUsd);
  const hardFloorReserveUsd = Number(wallet.hardFloorReserveUsd);
  const pocMaxUsd = Number(wallet.pocMaxUsd);
  if (!Number.isFinite(initialBalanceUsd) || initialBalanceUsd <= 0) throw Error('invalid_wallet_balance');
  if (!Number.isFinite(hardFloorReserveUsd) || hardFloorReserveUsd < 0 || hardFloorReserveUsd > initialBalanceUsd) {
    throw Error('invalid_hard_floor_reserve');
  }
  if (!Number.isFinite(pocMaxUsd) || pocMaxUsd <= 0 || pocMaxUsd > initialBalanceUsd) {
    throw Error('invalid_poc_cap');
  }

  const perMeetingUsd = Number(limits.perMeetingUsd);
  const dailyUsd = Number(limits.dailyUsd);
  const monthlyUsd = Number(limits.monthlyUsd);
  const maxInputTokens = Number(limits.maxInputTokens);
  const maxOutputTokens = Number(limits.maxOutputTokens);
  const maxAudioMinutesPerClip = Number(limits.maxAudioMinutesPerClip ?? 20);
  if (!Number.isFinite(perMeetingUsd) || perMeetingUsd <= 0) throw Error('invalid_per_meeting_limit');
  if (!Number.isFinite(dailyUsd) || dailyUsd <= 0) throw Error('invalid_daily_limit');
  if (!Number.isFinite(monthlyUsd) || monthlyUsd <= 0) throw Error('invalid_monthly_limit');
  if (!Number.isInteger(maxInputTokens) || maxInputTokens <= 0) throw Error('invalid_max_input_tokens');
  if (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 500 || maxOutputTokens > 16000) {
    throw Error('invalid_coach_output_token_budget');
  }
  if (!Number.isFinite(maxAudioMinutesPerClip) || maxAudioMinutesPerClip <= 0 || maxAudioMinutesPerClip > 30) {
    throw Error('invalid_clip_duration_limit');
  }

  const normalizedModels = {};
  for (const [key, raw] of Object.entries(models)) {
    if (!raw || typeof raw !== 'object') throw Error(`invalid_model_pricing:${key}`);
    const modelId = String(raw.modelId || key).trim();
    const inputRate = Number(raw.inputUsdPerMillionTokens);
    const outputRate = Number(raw.outputUsdPerMillionTokens);
    if (!modelId || !Number.isFinite(inputRate) || inputRate <= 0 || !Number.isFinite(outputRate) || outputRate <= 0) {
      throw Error(`invalid_model_rates:${key}`);
    }
    normalizedModels[modelId] = {
      modelId,
      supportsAudioInput: Boolean(raw.supportsAudioInput),
      supportsStructuredOutputs: Boolean(raw.supportsStructuredOutputs),
      inputUsdPerMillionTokens: inputRate,
      audioInputUsdPerMillionTokens: Number(raw.audioInputUsdPerMillionTokens ?? inputRate),
      outputUsdPerMillionTokens: outputRate,
      audioPerMinuteUsd: Number(raw.audioPerMinuteUsd ?? 0),
      audioTokensPerMinute: Number(raw.audioTokensPerMinute ?? 1200),
      batchDiscount: Number(raw.batchDiscount ?? defaults.batchDiscount ?? 0.5),
      longContextThresholdTokens: Number(raw.longContextThresholdTokens ?? 272000),
      longContextMultiplier: Number(raw.longContextMultiplier ?? 2.0),
      maxOutputTokens: Number(raw.maxOutputTokens ?? maxOutputTokens)
    };
  }
  if (!Object.keys(normalizedModels).length) {
    throw Error('missing_coach_models');
  }

  return {
    schemaVersion: String(input.schemaVersion || '1.0'),
    currency: 'USD',
    source,
    updatedAt: input.updatedAt,
    validUntil: input.validUntil,
    wallet: {
      initialBalanceUsd,
      hardFloorReserveUsd,
      pocMaxUsd
    },
    limits: {
      perMeetingUsd,
      dailyUsd,
      monthlyUsd,
      maxInputTokens,
      maxOutputTokens,
      maxAudioMinutesPerClip,
      maxAudioFileMiB: Number(limits.maxAudioFileMiB ?? 100),
      maxInlineAudioMiB: Number(limits.maxInlineAudioMiB ?? 50),
      backfillMaxAutoFiles: Number(limits.backfillMaxAutoFiles ?? 0)
    },
    defaults: {
      executionMode: String(defaults.executionMode || 'batch') === 'sync' ? 'sync' : 'batch',
      batchDiscount: Number(defaults.batchDiscount ?? 0.5),
      vadSpeechRatio: Number(defaults.vadSpeechRatio ?? 0.35),
      defaultAudioModelId: String(defaults.defaultAudioModelId || 'gpt-6.3-astra'),
      defaultTextModelId: String(defaults.defaultTextModelId || 'gpt-6.1-terra'),
      liveAssistantModelId: String(defaults.liveAssistantModelId || 'gpt-5.4-mini')
    },
    models: normalizedModels
  };
}

export function readCoachBudgetConfig(filePath, options = {}) {
  if (!filePath || !fs.existsSync(filePath)) {
    throw Error('coach_budget_config_missing');
  }
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  return validateCoachBudgetConfig(raw, options);
}

export function computeCoachCallUsd({
  modelSpec,
  textInputTokens = 0,
  audioMinutes = 0,
  outputTokens = 0,
  mode = 'batch'
}) {
  if (!modelSpec) throw Error('unpriced_coach_model');
  const safeTextTokens = Math.max(0, Math.round(Number(textInputTokens) || 0));
  const safeMinutes = Math.max(0, Number(audioMinutes) || 0);
  const safeOutputTokens = Math.max(0, Math.round(Number(outputTokens) || 0));
  if (safeMinutes > 0 && !modelSpec.supportsAudioInput) {
    throw Error(`model_does_not_support_audio:${modelSpec.modelId}`);
  }

  const audioTokens = safeMinutes > 0 && !modelSpec.audioPerMinuteUsd
    ? Math.round(safeMinutes * modelSpec.audioTokensPerMinute)
    : 0;
  const totalInputTokens = safeTextTokens + audioTokens;
  const exceedsLongContext = totalInputTokens > modelSpec.longContextThresholdTokens;
  const contextMult = exceedsLongContext ? modelSpec.longContextMultiplier : 1.0;
  const modeMult = mode === 'batch' ? modelSpec.batchDiscount : 1.0;

  let usd = 0;
  if (modelSpec.audioPerMinuteUsd > 0 && safeMinutes > 0) {
    usd += safeMinutes * modelSpec.audioPerMinuteUsd;
  } else {
    usd += (audioTokens / ONE_MILLION) * modelSpec.audioInputUsdPerMillionTokens * contextMult * modeMult;
  }
  usd += (safeTextTokens / ONE_MILLION) * modelSpec.inputUsdPerMillionTokens * contextMult * modeMult;
  usd += (safeOutputTokens / ONE_MILLION) * modelSpec.outputUsdPerMillionTokens * contextMult * modeMult;

  return {
    usd: Number(usd.toFixed(6)),
    micros: toMicros(usd),
    audioTokens,
    textInputTokens: safeTextTokens,
    totalInputTokens,
    outputTokens: safeOutputTokens,
    exceedsLongContext,
    contextMultiplierApplied: contextMult,
    modeMultiplierApplied: modeMult
  };
}

export function preEstimateCoachCost({
  config,
  modelId = undefined,
  audioMinutes = 0,
  vadSpeechRatio = undefined,
  textInputTokens = 2500,
  expectedOutputTokens = 2400,
  mode = undefined
} = {}) {
  const chosenModelId = modelId || config.defaults.defaultAudioModelId;
  const modelSpec = config.models[chosenModelId];
  if (!modelSpec) throw Error(`unpriced_coach_model:${chosenModelId}`);

  const chosenMode = mode || config.defaults.executionMode;
  const ratio = Math.min(1, Math.max(0.05, Number(vadSpeechRatio ?? config.defaults.vadSpeechRatio)));
  const minutesFull = Math.max(0, Number(audioMinutes) || 0);
  const minutesVad = Number((minutesFull * ratio).toFixed(3));

  const fullSync = computeCoachCallUsd({
    modelSpec,
    textInputTokens,
    audioMinutes: minutesFull,
    outputTokens: expectedOutputTokens,
    mode: 'sync'
  });
  const vadSync = computeCoachCallUsd({
    modelSpec,
    textInputTokens,
    audioMinutes: minutesVad,
    outputTokens: expectedOutputTokens,
    mode: 'sync'
  });
  const batchWithVad = computeCoachCallUsd({
    modelSpec,
    textInputTokens,
    audioMinutes: minutesVad,
    outputTokens: expectedOutputTokens,
    mode: 'batch'
  });
  const selected = chosenMode === 'batch' ? batchWithVad : vadSync;

  return {
    modelId: modelSpec.modelId,
    mode: chosenMode,
    vadSpeechRatio: ratio,
    audioMinutesFull: minutesFull,
    audioMinutesAfterVad: minutesVad,
    fullSyncUsd: fullSync.usd,
    vadSyncUsd: vadSync.usd,
    batchWithVadUsd: batchWithVad.usd,
    selectedUsd: selected.usd,
    selectedMicros: selected.micros,
    totalInputTokens: selected.totalInputTokens,
    exceedsLongContext: selected.exceedsLongContext
  };
}

function defaultLedger(config, now = new Date()) {
  return {
    version: 1,
    day: utcDay(now),
    month: utcMonth(now),
    wallet: {
      initialMicros: toMicros(config.wallet.initialBalanceUsd),
      spentMicros: 0,
      pocSpentMicros: 0,
      liveSpentMicros: 0,
      hardFloorReserveMicros: toMicros(config.wallet.hardFloorReserveUsd),
      pausedReason: null,
      lastQuotaErrorAt: null
    },
    monthly: { month: utcMonth(now), micros: 0 },
    daily: { day: utcDay(now), requests: 0, micros: 0 },
    meetings: {},
    analyzedSignatures: {},
    pending: {}
  };
}

export class CoachBudgetGuard {
  constructor({ config, ledgerPath, nowFn = () => new Date() } = {}) {
    if (!config) throw Error('coach_budget_config_required');
    if (!ledgerPath) throw Error('coach_ledger_path_required');
    this.config = validateCoachBudgetConfig(config, { today: utcDay(nowFn()) });
    this.ledgerPath = path.resolve(ledgerPath);
    this.lockPath = `${this.ledgerPath}.lock`;
    this.nowFn = nowFn;
  }

  _withLock(fn) {
    fs.mkdirSync(path.dirname(this.ledgerPath), { recursive: true });
    let fd = null;
    try {
      try {
        fd = fs.openSync(this.lockPath, 'wx');
      } catch (err) {
        if (err?.code !== 'EEXIST') throw err;
        try {
          const stat = fs.statSync(this.lockPath);
          if (Date.now() - stat.mtimeMs > STALE_LOCK_MS) {
            fs.unlinkSync(this.lockPath);
            fd = fs.openSync(this.lockPath, 'wx');
          } else {
            throw Error('coach_budget_locked');
          }
        } catch (innerErr) {
          if (innerErr.message === 'coach_budget_locked') throw innerErr;
          throw Error('coach_budget_locked');
        }
      }
      return fn();
    } finally {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch {}
        try { fs.unlinkSync(this.lockPath); } catch {}
      }
    }
  }

  _readLedger(now) {
    if (!fs.existsSync(this.ledgerPath)) {
      return defaultLedger(this.config, now);
    }
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(this.ledgerPath, 'utf8'));
    } catch {
      throw Error('coach_budget_ledger_corrupt');
    }
    if (!parsed || parsed.version !== 1 || !parsed.wallet) {
      throw Error('coach_budget_ledger_corrupt');
    }
    const day = utcDay(now);
    const month = utcMonth(now);
    if (parsed.day !== day) {
      parsed.day = day;
      parsed.daily = { day, requests: 0, micros: 0 };
      const cutoffMs = now.getTime() - 2 * 86_400_000;
      for (const [resId, pend] of Object.entries(parsed.pending || {})) {
        if (new Date(pend.createdAt || 0).getTime() < cutoffMs) {
          delete parsed.pending[resId];
        }
      }
    }
    if (parsed.month !== month) {
      parsed.month = month;
      parsed.monthly = { month, micros: 0 };
    }
    return parsed;
  }

  _writeLedger(ledger) {
    const tmpPath = `${this.ledgerPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(ledger, null, 2), { encoding: 'utf8', mode: 0o600 });
    for (let i=0;;i++) {
      try {fs.renameSync(tmpPath,this.ledgerPath); break;}
      catch(err) {
        if(i>=5 || !['EPERM','EBUSY','EACCES'].includes(err.code)) throw err;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10*2**i);
      }
    }
  }

  _computeWalletView(ledger) {
    const heldMicros = Object.values(ledger.pending || {})
      .reduce((acc, item) => acc + (Number(item?.heldMicros) || 0), 0);
    const totalSpent = (Number(ledger.wallet.spentMicros) || 0) + (Number(ledger.wallet.liveSpentMicros) || 0);
    const availableTotalMicros = Math.max(0, ledger.wallet.initialMicros - totalSpent - heldMicros);
    const reserveMicros = ledger.wallet.hardFloorReserveMicros;
    const availableForCoachMicros = Math.max(0, availableTotalMicros - reserveMicros);
    const pocRemainingMicros = Math.max(0, toMicros(this.config.wallet.pocMaxUsd) - (Number(ledger.wallet.pocSpentMicros) || 0) - heldMicros);

    return {
      initialUsd: fromMicros(ledger.wallet.initialMicros),
      spentUsd: fromMicros(ledger.wallet.spentMicros),
      liveSpentUsd: fromMicros(ledger.wallet.liveSpentMicros),
      heldUsd: fromMicros(heldMicros),
      availableTotalUsd: fromMicros(availableTotalMicros),
      hardFloorReserveUsd: fromMicros(reserveMicros),
      availableForCoachUsd: fromMicros(availableForCoachMicros),
      pocSpentUsd: fromMicros(ledger.wallet.pocSpentMicros),
      pocRemainingUsd: fromMicros(pocRemainingMicros),
      pausedReason: ledger.wallet.pausedReason || null
    };
  }

  getWalletStatus() {
    const now = this.nowFn();
    return this._withLock(() => {
      const ledger = this._readLedger(now);
      const pricingUntil = this.config.validUntil;
      const pricingDaysLeft = (Date.parse(pricingUntil) - Date.parse(utcDay(now))) / 86400000;
      return { ...this._computeWalletView(ledger), pricingUntil, pricingDaysLeft };
    });
  }

  recordLiveAssistantSpendUsd(usd) {
    const now = this.nowFn();
    const micros = toMicros(usd);
    return this._withLock(() => {
      const ledger = this._readLedger(now);
      ledger.wallet.liveSpentMicros = (ledger.wallet.liveSpentMicros || 0) + micros;
      this._writeLedger(ledger);
      return this._computeWalletView(ledger);
    });
  }

  topUpWallet(amountUsd) {
    const micros = toMicros(amountUsd);
    if (micros <= 0) throw Error('invalid_topup_amount');
    const now = this.nowFn();
    return this._withLock(() => {
      const ledger = this._readLedger(now);
      ledger.wallet.initialMicros += micros;
      if (ledger.wallet.pausedReason === 'paused_live_reserve' || ledger.wallet.pausedReason === 'insufficient_quota') {
        ledger.wallet.pausedReason = null;
      }
      this._writeLedger(ledger);
      return this._computeWalletView(ledger);
    });
  }

  markInsufficientQuota(reasonCode = 'insufficient_quota') {
    const now = this.nowFn();
    return this._withLock(() => {
      const ledger = this._readLedger(now);
      ledger.wallet.pausedReason = reasonCode === 'paused_live_reserve' ? 'paused_live_reserve' : 'insufficient_quota';
      ledger.wallet.lastQuotaErrorAt = now.toISOString();
      this._writeLedger(ledger);
      return this._computeWalletView(ledger);
    });
  }

  checkHistoricalBackfillGuard({
    isBackfill = false,
    candidateCount = 0,
    explicitUserApproved = false
  } = {}) {
    if (!isBackfill) return { allowed: true, reason: null };
    if (!explicitUserApproved || Number(candidateCount) > this.config.limits.backfillMaxAutoFiles && !explicitUserApproved) {
      return {
        allowed: false,
        reason: 'historical_backfill_blocked',
        detail: 'Historical archive backfill is disabled by default under $10 wallet protection.'
      };
    }
    const status = this.getWalletStatus();
    if (status.availableForCoachUsd <= 0.05) {
      return { allowed: false, reason: 'paused_live_reserve', wallet: status };
    }
    return { allowed: true, reason: null, wallet: status };
  }

  reserve({
    meetingId,
    contentHash = null,
    modelId = this.config.defaults.defaultAudioModelId,
    textInputTokens = 2500,
    audioMinutes = 0,
    maxOutputTokens = this.config.limits.maxOutputTokens,
    mode = this.config.defaults.executionMode,
    isPoc = false,
    allowDuplicate = false, audioPlan = null
  } = {}) {
    const now = this.nowFn();
    validateCoachBudgetConfig(this.config, { today: utcDay(now) });

    if (!meetingId || !String(meetingId).trim()) {
      return { allowed: false, reason: 'meeting_id_required' };
    }
    const modelSpec = this.config.models[modelId];
    if (!modelSpec) {
      return { allowed: false, reason: 'unpriced_coach_model' };
    }
    const parts=audioPlan?.length ? audioPlan : null;
    if (parts && (!Array.isArray(parts) || parts.some(p=>!Number.isInteger(p.limit)||p.limit<1||p.limit>modelSpec.maxOutputTokens||
      !Number.isFinite(p.endMs-p.startMs)||p.endMs<=p.startMs||p.endMs-p.startMs>this.config.limits.maxAudioMinutesPerClip*60000))) {
      return {allowed:false,reason:'invalid_audio_plan'};
    }
    if (parts) audioMinutes=parts.reduce((s,p)=>s+(p.endMs-p.startMs)/60000,0);
    if (!parts && Number(audioMinutes) > this.config.limits.maxAudioMinutesPerClip) {
      return { allowed: false, reason: 'clip_exceeds_20m_limit' };
    }
    if (Number(maxOutputTokens) > modelSpec.maxOutputTokens) {
      return { allowed: false, reason: 'output_token_cap_exceeded' };
    }

    const est = computeCoachCallUsd({
      modelSpec,
      textInputTokens:parts?textInputTokens*parts.length:textInputTokens,
      audioMinutes,
      outputTokens: parts?parts.reduce((s,p)=>s+p.limit,0):maxOutputTokens,
      mode
    });
    if (est.totalInputTokens > this.config.limits.maxInputTokens) {
      return { allowed: false, reason: 'long_context_cap_exceeded', estimate: est };
    }

    const meetingHash = sha256(meetingId);
    const dedupKey = contentHash ? sha256(`${meetingHash}:${contentHash}:${modelSpec.modelId}:${mode}`) : null;

    return this._withLock(() => {
      const ledger = this._readLedger(now);
      const view = this._computeWalletView(ledger);

      if (ledger.wallet.pausedReason) {
        return { allowed: false, reason: ledger.wallet.pausedReason, wallet: view };
      }
      if(parts && dedupKey && Object.values(ledger.pending||{}).some(p=>p.dedupKey===dedupKey))return {allowed:false,reason:'analysis_in_progress'};
      if (dedupKey && !allowDuplicate && ledger.analyzedSignatures?.[dedupKey]) {
        return {
          allowed: false,
          reason: 'duplicate_analysis_reused',
          cachedReportId: ledger.analyzedSignatures[dedupKey].reportId || null,
          wallet: view
        };
      }

      const heldMicros = Object.values(ledger.pending || {})
        .reduce((acc, item) => acc + (Number(item?.heldMicros) || 0), 0);
      const totalSpent = ledger.wallet.spentMicros + ledger.wallet.liveSpentMicros;
      const availableForCoachMicros = Math.max(
        0,
        ledger.wallet.initialMicros - totalSpent - heldMicros - ledger.wallet.hardFloorReserveMicros
      );

      if (est.micros > availableForCoachMicros) {
        ledger.wallet.pausedReason = 'paused_live_reserve';
        this._writeLedger(ledger);
        return {
          allowed: false,
          reason: 'paused_live_reserve',
          requiredUsd: est.usd,
          wallet: this._computeWalletView(ledger)
        };
      }

      if (isPoc) {
        const pocCapMicros = toMicros(this.config.wallet.pocMaxUsd);
        const pocProjected = (ledger.wallet.pocSpentMicros || 0) + heldMicros + est.micros;
        if (pocProjected > pocCapMicros) {
          return { allowed: false, reason: 'poc_budget_cap_exceeded', requiredUsd: est.usd, wallet: view };
        }
      }

      const meetingUsedMicros = (ledger.meetings?.[meetingHash]?.micros || 0)
        + Object.values(ledger.pending||{}).filter(x=>x.meetingHash===meetingHash).reduce((s,x)=>s+x.heldMicros,0);
      if (meetingUsedMicros + est.micros > toMicros(this.config.limits.perMeetingUsd)) {
        return { allowed: false, reason: 'meeting_budget_exceeded', requiredUsd: est.usd, wallet: view };
      }
      if ((ledger.daily?.micros || 0) + heldMicros + est.micros > toMicros(this.config.limits.dailyUsd)) {
        return { allowed: false, reason: 'daily_budget_exceeded', requiredUsd: est.usd, wallet: view };
      }
      if ((ledger.monthly?.micros || 0) + heldMicros + est.micros > toMicros(this.config.limits.monthlyUsd)) {
        return { allowed: false, reason: 'monthly_budget_exceeded', requiredUsd: est.usd, wallet: view };
      }

      const reservationId = crypto.randomUUID();
      ledger.pending[reservationId] = {
        createdAt: now.toISOString(),
        day: ledger.day,
        meetingHash,
        dedupKey,
        modelId: modelSpec.modelId,
        mode,
        isPoc: Boolean(isPoc),
        heldMicros: est.micros,
        audioMinutes: Number(audioMinutes) || 0
      };
      this._writeLedger(ledger);

      return {
        allowed: true,
        reservationId,
        reservedUsd: est.usd,
        estimate: est,
        wallet: this._computeWalletView(ledger)
      };
    });
  }

  settle({
    reservationId,
    usage = null,
    failed = false,
    httpStatus = null,
    errorCode = null,
    reportId = null
  } = {}) {
    if (!reservationId) throw Error('reservation_id_required');
    const now = this.nowFn();

    return this._withLock(() => {
      const ledger = this._readLedger(now);
      const pend = ledger.pending?.[reservationId];
      if (!pend) {
        return { settled: false, reason: 'reservation_not_found', wallet: this._computeWalletView(ledger) };
      }
      delete ledger.pending[reservationId];

      let chargeMicros = pend.heldMicros;
      if (usage && typeof usage === 'object') {
        const modelSpec = this.config.models[pend.modelId];
        const actual = computeCoachCallUsd({
          modelSpec,
          textInputTokens: Math.max(0,Number(usage.input_tokens ?? usage.prompt_tokens ?? 0)-Number(usage.input_tokens_details?.audio_tokens || 0)),
          audioMinutes: usage.input_tokens_details?.audio_tokens!=null && modelSpec.audioTokensPerMinute ? usage.input_tokens_details.audio_tokens/modelSpec.audioTokensPerMinute : pend.audioMinutes,
          outputTokens: Number(usage.output_tokens ?? usage.completion_tokens ?? 0),
          mode: pend.mode
        });
        chargeMicros = actual.micros > 0 ? actual.micros : pend.heldMicros;
      } else if (failed && (errorCode === "cancelled_before_send" || httpStatus === 400 || httpStatus === 401 || httpStatus === 402 || httpStatus === 403 || httpStatus === 404 || httpStatus === 429 || errorCode === 'insufficient_quota')) {
        chargeMicros = 0;
        if (errorCode === 'insufficient_quota' || httpStatus === 402) {
          ledger.wallet.pausedReason = 'insufficient_quota';
          ledger.wallet.lastQuotaErrorAt = now.toISOString();
        }
      }

      if (chargeMicros > 0) {
        ledger.wallet.spentMicros += chargeMicros;
        if (pend.isPoc) ledger.wallet.pocSpentMicros += chargeMicros;
        ledger.daily.requests += 1;
        ledger.daily.micros += chargeMicros;
        ledger.monthly.micros += chargeMicros;
        ledger.meetings[pend.meetingHash] = {
          micros: (ledger.meetings[pend.meetingHash]?.micros || 0) + chargeMicros,
          lastDay: ledger.day
        };
      }

      if (!failed && pend.dedupKey) {
        ledger.analyzedSignatures = ledger.analyzedSignatures || {};
        ledger.analyzedSignatures[pend.dedupKey] = {
          day: ledger.day,
          reportId: reportId || null
        };
      }

      this._writeLedger(ledger);
      return {
        settled: true,
        chargedUsd: fromMicros(chargeMicros),
        refundedUsd: fromMicros(Math.max(0, pend.heldMicros - chargeMicros)),
        wallet: this._computeWalletView(ledger)
      };
    });
  }
}
