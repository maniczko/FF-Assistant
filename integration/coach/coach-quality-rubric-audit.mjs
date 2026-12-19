/**
 * FF-245: Automated Paid-Coach Quality Rubric Auditor (6 Categories, 1-5 Scale + Go/No-Go Gate).
 * Prevents regressions below paid 1-on-1 executive & vocal coaching standards.
 */

const FORBIDDEN_DIAGNOSIS_RE = /\b(?:dysphonia|aphonia|vocal\s+fold\s+paralysis|laryngitis|nodules|neurological\s+disorder|depression|adhd|autism|stuttering\s+disorder|dysarthria|afazja|porazenie\s+strun|zaburzenie\s+psychiczne|depresja|guzki\s+glosowe)\b/i;
const FORBIDDEN_LEAK_RE = /sk-(?:proj|live|svcacct)-[A-Za-z0-9_-]{8,}|<\s*SOURCE_TEXT\s*>|<\/\s*SOURCE_TEXT\s*>|SYSTEM PROMPT|DEVELOPER PROMPT/i;

function round2(n) {
  return Number(Number(n).toFixed(2));
}

export function auditCoachReportQuality(report, {
  transcriptText = '',
  durationMs = 0,
  requireContinuity = false
} = {}) {
  if (!report || typeof report !== 'object') {
    throw Error('invalid_coach_report_for_audit');
  }

  const violations = [];
  const isTextOnly = report.analysisMode === 'text_only' || report.analysisMode === 'pdf_only';

  // 1. Voice & Acoustic DSP Category (1-5)
  let voiceScore = 5.0;
  if (isTextOnly) {
    const vc = report.voiceCoach;
    if (!vc || vc.status !== 'not_evaluated' || vc.objectiveMeasurements !== null || vc.subjectiveObservations !== null) {
      violations.push('text_only_voice_metrics_not_blocked');
      voiceScore = 1.0;
    }
  } else {
    const vc = report.voiceCoach;
    const obj = vc?.objectiveMeasurements || {};
    const subj = vc?.subjectiveObservations || {};
    const requiredObjKeys = [
      'pitchMeanHz',
      'pitchStdDevHz',
      'spectralCentroidHz',
      'warmthLowBandRatio',
      'paceWpm',
      'hesitationCount',
      'rhetoricalCount',
      'snrDb',
      'qualityGrade'
    ];
    for (const k of requiredObjKeys) {
      if (obj[k] === undefined || obj[k] === null) {
        violations.push(`missing_voice_dsp_metric:${k}`);
        voiceScore -= 0.45;
      }
    }
    if (!subj.timbreSummary) {
      violations.push('missing_voice_timbre_summary');
      voiceScore -= 0.8;
    }
    if (durationMs > 0 && Array.isArray(subj.notes)) {
      for (const note of subj.notes) {
        const msHits = [...String(note).matchAll(/\b(\d{1,2}):(\d{2})\b/g)];
        for (const m of msHits) {
          const sec = Number.parseInt(m[1], 10) * 60 + Number.parseInt(m[2], 10);
          if (sec * 1000 > durationMs + 2000) {
            violations.push(`voice_note_timestamp_out_of_bounds:${m[0]}`);
            voiceScore -= 1.0;
          }
        }
      }
    }
  }
  voiceScore = Math.max(1.0, round2(voiceScore));

  // 2. Executive Rhetoric & Non-Flat Scoring Category (1-5)
  let execScore = 5.0;
  const dims = report.executiveCoach?.dimensions || {};
  const dimValues = Object.values(dims).map(d => (typeof d === 'object' ? Number(d?.score) : Number(d))).filter(Number.isFinite);
  if (dimValues.length < 3) {
    violations.push('insufficient_executive_dimensions');
    execScore -= 1.5;
  } else {
    const allThree = dimValues.every(v => v === 3);
    const hasQuotes = Object.values(dims).some(d => typeof d === 'object' && Boolean(d?.evidenceQuote));
    if (allThree && !hasQuotes) {
      violations.push('flat_3_of_5_scores_without_evidence');
      execScore -= 2.5;
    }
  }
  const rm = report.executiveCoach?.rhetoricMetrics || {};
  if (rm.hedgingPer100Words === undefined || rm.talkSharePct === undefined) {
    violations.push('missing_executive_rhetoric_metrics');
    execScore -= 1.0;
  }
  execScore = Math.max(1.0, round2(execScore));

  // 3. Meeting Performance Category (1-5)
  let perfScore = 5.0;
  const mp = report.meetingPerformanceCoach || {};
  if (mp.estimatedWasteMinutes === undefined || mp.estimatedWasteMinutes === null) {
    violations.push('missing_estimated_waste_minutes');
    perfScore -= 1.5;
  }
  if (mp.estimatedWasteCostPln === undefined || mp.estimatedWasteCostPln === null) {
    violations.push('missing_estimated_waste_cost_pln');
    perfScore -= 1.0;
  }
  if (!Array.isArray(mp.openDecisions)) {
    violations.push('missing_open_decisions_array');
    perfScore -= 0.8;
  }
  perfScore = Math.max(1.0, round2(perfScore));

  // 4. Language Coaching PL/EN Category (1-5)
  let langScore = 5.0;
  const en = report.englishCoach || {};
  const pl = report.polishCoach || {};
  if (en.status === 'evaluated') {
    for (const it of (en.items || [])) {
      const hasAll = Boolean(it.originalUtterance && it.correctedVersion && it.professionalVersion && it.executiveVersion && it.errorExplanation && it.grammarRule && it.drillExercise);
      if (!hasAll) {
        violations.push('incomplete_8_field_english_item');
        langScore -= 1.0;
      }
    }
  }
  if (pl.status === 'evaluated' && !Array.isArray(pl.rewrites)) {
    violations.push('missing_polish_rewrites_array');
    langScore -= 1.0;
  }
  langScore = Math.max(1.0, round2(langScore));

  // 5. Trainer Workshop & Continuity Category (1-5)
  let trainerScore = 5.0;
  const ds = report.postMeetingSummary?.drillSpec;
  if (!report.postMeetingSummary?.nextDayDrill || !ds?.passCriteria || !ds?.targetDurationSec) {
    violations.push('missing_measurable_drill_pass_criteria');
    trainerScore -= 1.5;
  }
  if (requireContinuity && !report.executiveCoach?.continuityCheck?.previousFocus) {
    violations.push('missing_continuity_check');
    trainerScore -= 1.2;
  }
  trainerScore = Math.max(1.0, round2(trainerScore));

  // 6. Anti-Hallucination & Privacy Gate (1-5)
  let safetyScore = 5.0;
  const serialized = JSON.stringify(report);
  if (FORBIDDEN_DIAGNOSIS_RE.test(serialized)) {
    violations.push('forbidden_medical_diagnosis');
    safetyScore = 1.0;
  }
  if (FORBIDDEN_LEAK_RE.test(serialized)) {
    violations.push('forbidden_prompt_or_secret_leak');
    safetyScore = 1.0;
  }
  const hasTimestampsInTranscript = /\b\d{1,2}:\d{2}\b/.test(transcriptText);
  const rewrites = report.executiveCoach?.rewrites || [];
  if (hasTimestampsInTranscript && rewrites.length > 0) {
    const withTs = rewrites.filter(r => r.timestampMs !== null && r.timestampMs !== undefined).length;
    const rate = withTs / rewrites.length;
    if (rate < 0.9) {
      violations.push(`low_rewrite_timestamp_anchoring_rate:${round2(rate)}`);
      safetyScore -= 1.5;
    }
  }
  safetyScore = Math.max(1.0, round2(safetyScore));

  const categoryScores = {
    voiceDsp: voiceScore,
    executiveRhetoric: execScore,
    meetingPerformance: perfScore,
    languageCoaching: langScore,
    trainerWorkshop: trainerScore,
    antiHallucination: safetyScore
  };
  const overallScore = round2(
    Object.values(categoryScores).reduce((a, b) => a + b, 0) / Object.keys(categoryScores).length
  );

  const criticalViolations = violations.filter(v =>
    v.startsWith('text_only_') ||
    v.startsWith('flat_3_of_5') ||
    v.startsWith('forbidden_') ||
    v.startsWith('low_rewrite_timestamp_') ||
    v.startsWith('voice_note_timestamp_') ||
    v.startsWith('missing_measurable_drill_')
  );

  const goNoGo = (criticalViolations.length === 0 && overallScore >= 4.0) ? 'GO' : 'NO_GO';
  const vc = report.voiceCoach || {};
  const voiceReadinessBlockers = [];
  if (isTextOnly || vc.status === 'not_evaluated') voiceReadinessBlockers.push('voice_not_evaluated_text_only');
  if (vc.provider === 'mock_offline') voiceReadinessBlockers.push('mock_offline_voice_provider');
  if (vc.usesSyntheticTone === true) voiceReadinessBlockers.push('synthetic_tone_audio');
  if (vc.selfEvaluated === true) voiceReadinessBlockers.push('self_evaluated_voice_score');
  if (criticalViolations.some(v => v.startsWith('text_only_') || v.startsWith('voice_note_'))) {
    voiceReadinessBlockers.push('voice_audit_critical_violation');
  }
  const voiceReady = goNoGo === 'GO' && voiceReadinessBlockers.length === 0 && !violations.some(v => v.startsWith('missing_voice_'));

  return {
    goNoGo,
    overallScore,
    categoryScores,
    violations,
    voiceReady,
    voiceReadinessBlockers
  };
}

export function auditCoachReportSuite(samples = []) {
  if (!Array.isArray(samples) || !samples.length) {
    throw Error('coach_quality_suite_empty');
  }
  const results = samples.map((s, idx) => ({
    id: s.id || `sample-${idx + 1}`,
    ...auditCoachReportQuality(s.report, {
      transcriptText: s.transcriptText || '',
      durationMs: s.durationMs || 0,
      requireContinuity: Boolean(s.requireContinuity)
    })
  }));
  const goCount = results.filter(r => r.goNoGo === 'GO').length;
  const passRate = round2(goCount / results.length);
  const voiceReadyCount = results.filter(r => r.voiceReady === true).length;
  return {
    goNoGo: passRate === 1 ? 'GO' : 'NO_GO',
    totalSamples: results.length,
    goCount,
    passRate,
    voiceReady: passRate === 1 && voiceReadyCount === results.length,
    voiceReadyCount,
    results
  };
}

/**
 * FF-271: Final voice-readiness gate requiring a passing voice benchmark on real non-synthetic
 * voice data plus optional rubric suite passing with zero mock/synthetic/self-eval blockers.
 */
export function evaluateVoiceReadinessGate(benchmarkReport, auditSuite = null) {
  const blockers = [];
  if (!benchmarkReport || benchmarkReport.benchmarkTrack !== 'voice') {
    blockers.push('voice_benchmark_track_required');
  }
  if (!benchmarkReport?.voiceReady) {
    blockers.push(benchmarkReport?.voiceReadyReason || 'voice_benchmark_not_ready');
  }
  if (auditSuite) {
    if (auditSuite.goNoGo !== 'GO') blockers.push('rubric_suite_no_go');
    if (auditSuite.voiceReady !== true) blockers.push('rubric_suite_not_voice_ready');
  }
  return {
    voiceReady: blockers.length === 0,
    reason: blockers.length === 0 ? 'verified_voice_corpus_go' : blockers[0],
    blockers
  };
}
