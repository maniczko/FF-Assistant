import {buildFocusPlan} from './focus-plan.mjs';
import {prioritizeTurns,selectReplays,independentReview,applyTimings,wordDiagnostics} from './focus-review.mjs';
import { meetingGroup, lessonMemory, measureCandidates } from './lesson-practice.mjs';
/**
 * FF-214 / FF-215 / FF-216: 17-Stage Executive Communication Coach Orchestrator & Resilient Pipeline.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { normalizeProfileId } from './profile-vault.mjs';
import { ingestManualMediaFile, extractAudioTrackWithWmf } from './manual-audio-source.mjs';
import { computeVadAndAcoustics, readWavPcm16FromFile } from './vad-segmenter.mjs';
import { splitAudioIntoClips, MockOfflineProvider } from './speech-analysis-provider.mjs';
import { preEstimateCoachCost } from './coach-budget-guard.mjs';
import { buildLocalCoachDraft, extractSpeakerTurnSpans } from './coach-report-engine.mjs';
import { AUDIO_SCHEMA, mergeAudio, alignOnsets } from './audio-evidence.mjs';
import {alignWordTimes,audioPlan,clipWav,contextForClip,enrichReview,measureTurns} from './audio-review.mjs';
import { timeline,safeForDelivery } from './coach-evidence.mjs';
import { auditCoachReportQuality } from './coach-quality-rubric-audit.mjs';
import { buildCoachCrossCorrelation } from './coach-cross-correlation.mjs';
import { analyzeEnglishPronunciationLocal, assessWithAzureSpeech } from './pronunciation-engine.mjs';

const DIMENSION_ENTRY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['score', 'evidenceQuote', 'assessment'],
  properties: {
    score: { type: ['number','null'], enum:[null,1,1.5,2,2.5,3,3.5,4,4.5,5] },
    evidenceQuote: { type: 'string' },
    assessment: { type: 'string' }
  }
};

export const TERRA_REPORT_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['executiveCoach', 'englishCoach', 'polishCoach', 'meetingPerformanceCoach', 'postMeetingSummary'],
  properties: {
    executiveCoach: {
      type: 'object',
      additionalProperties: false,
      required: [
        'overallScore',
        'summary',
        'recommendedFrameworks',
        'dimensions',
        'dominantHabit',
        'continuityCheck',
        'rewrites'
      ],
      properties: {
        overallScore: { type: ['number','null'], enum:[null,1,1.5,2,2.5,3,3.5,4,4.5,5] },
        summary: { type: 'string' },
        recommendedFrameworks: { type: 'array', items: { type: 'string' } },
        dimensions: {
          type: 'object',
          additionalProperties: false,
          required: ['clarity', 'conciseness', 'executivePresence', 'decisionCommunication'],
          properties: {
            clarity: DIMENSION_ENTRY_SCHEMA,
            conciseness: DIMENSION_ENTRY_SCHEMA,
            executivePresence: DIMENSION_ENTRY_SCHEMA,
            decisionCommunication: DIMENSION_ENTRY_SCHEMA
          }
        },
        dominantHabit: {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'count', 'businessImpact', 'weeklyRule'],
          properties: {
            name: { type: 'string' },
            count: { type: 'integer' },
            businessImpact: { type: 'string' },
            weeklyRule: { type: 'string' }
          }
        },
        continuityCheck: {
          type: 'object',
          additionalProperties: false,
          required: ['previousFocus', 'observedOnThisMeeting', 'verdict'],
          properties: {
            previousFocus: { type: 'string' },
            observedOnThisMeeting: { type: 'string' },
            verdict: { type: 'string', enum: ['Poprawa', 'Bez zmian', 'Regres', 'Brak danych'] }
          }
        },
        rewrites: {
          type: 'array',
          maxItems: 5,
          items: {
            type: 'object',
            additionalProperties: false,
            required: [
              'turnId', 'timestampMs', 'supportQuotes',
              'originalUtterance',
              'improvedExecutiveVersion',
              'directiveVersion',
              'collaborativeVersion',
              'powerPhrase',
              'interlocutorEffect',
              'framework',
              'category',
              'weaknessReason',
              'rationale'
            ],
            properties: {
              turnId: {type:'string'}, supportQuotes:{type:'array',items:{type:'string'}}, timestampMs: { type: ['integer', 'null'] },
              originalUtterance: { type: 'string' },
              improvedExecutiveVersion: { type: 'string' },
              directiveVersion: { type: 'string' },
              collaborativeVersion: { type: 'string' },
              powerPhrase: { type: 'string' },
              interlocutorEffect: { type: 'string' },
              framework: { type: 'string' },
              category: { type: 'string' },
              weaknessReason: { type: 'string' },
              rationale: { type: 'string' }
            }
          }
        }
      }
    },
    englishCoach: {
      type: 'object',
      additionalProperties: false,
      required: ['items'],
      properties: {
        items: {
          type: 'array',
          maxItems: 6,
          items: {
            type: 'object',
            additionalProperties: false,
            required: [
              'turnId', 'originalUtterance',
              'correctedVersion',
              'professionalVersion',
              'executiveVersion',
              'errorExplanation',
              'grammarRule',
              'additionalExamples',
              'drillExercise',
              'asrSuspect'
            ],
            properties: {
              turnId:{type:'string'}, originalUtterance: { type: 'string' },
              correctedVersion: { type: 'string' },
              professionalVersion: { type: 'string' },
              executiveVersion: { type: 'string' },
              errorExplanation: { type: 'string' },
              grammarRule: { type: 'string' },
              additionalExamples: { type: 'array', items: { type: 'string' } },
              drillExercise: { type: 'string' },
              asrSuspect: { type: 'boolean' }
            }
          }
        }
      }
    },
    polishCoach: {
      type: 'object',
      additionalProperties: false,
      required: ['status', 'overallScore', 'dictionScore', 'clarityScore', 'evidenceQuote', 'corpSpeakCount', 'observations', 'rewrites'],
      properties: {
        status: { type: 'string', enum: ['evaluated', 'not_applicable'] },
        overallScore: { type: ['number','null'], enum:[null,1,1.5,2,2.5,3,3.5,4,4.5,5] },
        dictionScore: { type: 'null' },
        clarityScore: { type: ['number','null'], enum:[null,1,1.5,2,2.5,3,3.5,4,4.5,5] },
        evidenceQuote:{type:'string'}, corpSpeakCount: { type: 'integer' },
        observations: { type: 'array', items: { type: 'string' } },
        rewrites: {
          type: 'array',
          maxItems: 5,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['turnId','timestampMs', 'originalUtterance', 'conciseVersion', 'professionalVersion', 'executiveVersion', 'category', 'rationale'],
            properties: {
              timestampMs: { type: ['integer', 'null'] },
              originalUtterance: { type: 'string' },
              turnId:{type:'string'}, conciseVersion: { type: 'string' }, professionalVersion: { type:'string' },
              executiveVersion: { type: 'string' },
              category: { type: 'string' },
              rationale: { type: 'string' }
            }
          }
        }
      }
    },
    meetingPerformanceCoach: {
      type: 'object',
      additionalProperties: false,
      required: ['overallScore', 'evidenceQuote', 'goalAchieved', 'ownersAssigned', 'deadlinesSpecified', 'openDecisions', 'wasteTurnIds', 'estimatedWasteMinutes', 'blufLatencyAvgSec', 'timeSavingTip'],
      properties: {
        overallScore: { type: ['number','null'], enum:[null,1,1.5,2,2.5,3,3.5,4,4.5,5] },
        evidenceQuote:{type:'string'}, goalAchieved: { type: ['boolean','null'] },
        ownersAssigned: { type: ['boolean','null'] },
        deadlinesSpecified: { type: ['boolean','null'] },
        openDecisions: { type: 'array', maxItems: 4, items: { type: 'string' } },
        estimatedWasteMinutes: { type: ['number','null'],minimum:0 },
        wasteTurnIds:{type:'array',items:{type:'string'}},
        blufLatencyAvgSec: { type: 'null' },
        timeSavingTip: { type: 'string' }
      }
    },
    postMeetingSummary: {
      type: 'object',
      additionalProperties: false,
      required: ['topImprovements', 'topActions', 'nextDayDrill', 'drillSpec'],
      properties: {
        topImprovements: { type: 'array', maxItems: 3, items: { type: 'string' } },
        topActions: { type: 'array', maxItems: 3, items: { type: 'string' } },
        nextDayDrill: { type: 'string' },
        drillSpec: {
          type: 'object',
          additionalProperties: false,
          required: ['title', 'passCriteria', 'targetDurationSec', 'referenceExcerpt'],
          properties: {
            title: { type: 'string' },
            passCriteria: { type: 'string' },
            targetDurationSec: { type: 'integer' },
            referenceExcerpt: { type: 'string' }
          }
        }
      }
    }
  }
};

export function buildHybridTerraInstruction({
  userSpeaker = 'Speaker 1',
  language = 'pl',
  continuityHint = '',
  meetingType = ''
} = {}) {
  const prevLine = continuityHint
    ? `\nPREVIOUS_LESSON_GOALS: ${continuityHint}\nCheck whether those goals improved in this meeting and fill executiveCoach.continuityCheck.`
    : '\nNo prior lesson goals stored: set executiveCoach.continuityCheck.verdict to "Brak danych".';
  const ctxLine = meetingType && meetingType !== 'other'
    ? `\nMEETING_TYPE: ${meetingType} — calibrate expectations to this format (e.g., board/client requires crisp BLUF in <=30s; 1:1/team requires clear ownership).`
    : '';
  return `Act as a senior 1-on-1 C-level Executive Communication, Rhetoric & Bilingual Coach (500-900 PLN/h standard) analyzing ONLY "${userSpeaker}" in this business meeting (language: ${language === 'en' ? 'English' : 'Polish/English matching transcript'}).${ctxLine}${prevLine}
Scoring Rubric (1.0 to 5.0 in 0.5 steps — be candid like a paid human coach, allow identical scores when supported, never force a spread, null without evidence, NEVER default to polite 3.5-4.0):
- Executive & Rhetoric: 1.0–1.5 no thesis/heavy hedging; 2.0–2.5 operational dump before point; 3.0–3.5 workable mid-level but misses crisp BLUF or contains hedging; 4.0–4.5 clear BLUF + trade-offs + decisive ownership; 5.0 board-ready precision.
- Polish Coach: 1.0–2.0 heavy corp-speak/run-on clauses; 3.0–3.5 understandable but wordy or repetitive; 4.0–5.0 concise, idiomatic, spoken executive Polish.
- Meeting Performance: 1.0–2.0 no goal/owners/deadlines; 3.0–3.5 partial closure, open threads; 4.0–5.0 crisp Co+Kto+Do kiedy closure and high time discipline.
Spoken-Language Rewrite Rule ("Przeczytaj na głos"):
- Every rewrite MUST sound like natural spoken speech deliverable on 1 comfortable breath (<= 16 words per sentence, max 3 sentences, zero ChatGPT essay prose).
- Mark a natural pause with | and **one focus word** carrying the new information or decision.
- Keep topImprovements and topActions strictly to max 3 priorities (1 structure, 1 voice/delivery or meeting flow, 1 language) anchored in ONE root mechanism.
Return STRICT JSON matching the schema with keys:
- executiveCoach: {
    overallScore (1.0-5.0, step 0.5),
    summary (Polish 1-on-1 verdict explaining score contrasts without exposing private names),
    recommendedFrameworks (array from BLUF/PREP/Pyramid/SCQA/STAR),
    dimensions: {
      clarity: { score (1.0-5.0 step 0.5), evidenceQuote (verbatim quote from ${userSpeaker} or ""), assessment (concise Polish reason) },
      conciseness: { score, evidenceQuote, assessment },
      executivePresence: { score, evidenceQuote, assessment },
      decisionCommunication: { score, evidenceQuote, assessment }
    },
    dominantHabit: { name (e.g. "Miekki tryb proszacy / hedging"), count (integer occurrences across ${userSpeaker} turns), businessImpact (Polish), weeklyRule (1 concrete rule to break the habit) },
    continuityCheck: { previousFocus, observedOnThisMeeting, verdict ("Poprawa"|"Bez zmian"|"Regres"|"Brak danych") },
    rewrites: [{
      timestampMs,
      originalUtterance (EXACT verbatim substring from ${userSpeaker}),
      improvedExecutiveVersion,
      directiveVersion (short C-level assertive option),
      collaborativeVersion (short client-partner option),
      powerPhrase (1 short reusable anchor phrase <=12 words),
      interlocutorEffect (what happened right after this utterance in conversation),
      framework,
      category,
      weaknessReason (1 short Polish sentence why original weakens C-level authority),
      rationale
    }]
  }
- englishCoach: { items: [{ originalUtterance (EXACT verbatim English phrase spoken by ${userSpeaker}; empty array if no English spoken), correctedVersion, professionalVersion, executiveVersion, errorExplanation (identify PL->EN calques, tense/collocation issues, NEVER penalize Polish accent unless intelligibility breaks), grammarRule, additionalExamples (1-2 short examples), drillExercise, asrSuspect (true ONLY if awkward wording is likely an ASR transcription glitch rather than speaker error) }] }
- polishCoach: { status: "evaluated", evidenceQuote (exact words of the evaluated speaker supporting language scores or empty if unscored), overallScore (1.0-5.0 step 0.5), dictionScore: null, clarityScore (1.0-5.0 step 0.5), corpSpeakCount, observations (array of rhetorical/stylistic/hedging findings in Polish — NEVER rate ASR transcription typos as diction errors!), rewrites: [{ turnId, timestampMs, originalUtterance (EXACT verbatim Polish quote from ${userSpeaker}), conciseVersion, professionalVersion, executiveVersion, category ("skladnia"|"korpokalka"|"powtorzenie"|"precyzja"), rationale }] }
- meetingPerformanceCoach: { evidenceQuote (exact words of the evaluated speaker supporting this score, or empty if unscored), overallScore (1.0-5.0 step 0.5), goalAchieved (bool), ownersAssigned (bool), deadlinesSpecified (bool), openDecisions (array of 0-4 unclosed decisions in Polish), estimatedWasteMinutes (conservative possible saving in minutes <= total duration of wasteTurnIds, or 0 if no redundant turns exist), wasteTurnIds (only verified [tN | TARGET] turn IDs of redundant turns by the selected speaker, or [] when estimatedWasteMinutes is 0), blufLatencyAvgSec (null, measured locally), timeSavingTip (one Polish suggestion without duration or price) }
- postMeetingSummary: { topImprovements (array of 3 in Polish), topActions (array of 3 actionable steps in Polish), nextDayDrill (1 concrete 5-min exercise in Polish), drillSpec: { title, passCriteria (measurable targets e.g. "czas <= 30 s, tempo 135-155 WPM, min. 2 pauzy >= 600 ms"), targetDurationSec (integer 20-90), referenceExcerpt (target script to speak aloud) } }

Assess transcript content only. Never infer sound, heard stress or physiology.
Turns in SOURCE_TEXT may be prefixed with [tN | TARGET] (selected speaker) or [tN] (other speakers). Copy every originalUtterance and evidenceQuote verbatim from ONE SINGLE [tN | TARGET] line (at least 4 words so it matches uniquely) and return that exact tN as turnId.
For each rewrite, supply supportQuotes with up to three short verbatim excerpts by the same speaker directly supporting this recommendation, or [] when absent. Explain the business consequence, preserve conditional language. Use zero-based turnId t0, t1 etc. matching the [tN] labels. For the strongest objection identify the exact reply and only the observed next turn. No causal claims. Missing evidence means null score. No generic praise.
Give turnId for every English and Polish correction too. English examples must illustrate the specific rule and differ from the original sentence. All rewrites: max 16 words per sentence (powerPhrase max 12 words), max 3 sentences. Preserve conditions, uncertainty (może/chyba/możemy/można/planujemy/might/could), commitments, dates, currency, negation (nie/bez/not) and numbers exactly in EVERY rewrite variant — tighten structure and BLUF without dropping modal/conditional words or turning possibilities into promises. Mark a natural pause | and **one focus word**. Do not invent examples as evidence. Flag doubtful ASR. Select one mechanism as a hypothesis and one five minute drill on the quoted sentence.
Rules: NEVER invent quotes not present verbatim in SOURCE_TEXT; preserve all numbers/dates; NEVER output medical diagnoses; do not expose personal or client names.`;
}

export function buildHybridAstraInstruction({ userSpeaker = 'Speaker 1', vadMetrics = null } = {}) {
  const qualityWarn = vadMetrics?.qualityGrade === 'poor'
    ? '\nAUDIO_QUALITY_POOR: Input audio has severe noise or clipping. Do NOT fabricate acoustic praise; report the recording issue in timbreSummary and leave all scores null.'
    : '';
  const dspHint = vadMetrics
    ? `\nObjective DSP telemetry for this clip (use only as factual grounding, zero medical diagnoses): avgPause=${vadMetrics.avgPauseMs}ms, shortHesitations=${vadMetrics.hesitationCount ?? 0}, rhetoricalPauses=${vadMetrics.rhetoricalCount ?? 0}, longestSpeechRun=${((vadMetrics.maxBreathRunMs || 0) / 1000).toFixed(1)}s, sentenceEndVolumeDrops=${vadMetrics.endingFadeCount ?? 0}, risingSegmentEndsNotSentenceAligned=${vadMetrics.endingUptalkCount ?? 0}, pitchStdDev=${vadMetrics.pitchStdDevHz ?? 'n/a'}Hz, pitchStabilityPct=${vadMetrics.pitchStabilityPct ?? 'n/a'}%, spectralCentroidHz=${vadMetrics.spectralCentroidHz ?? 'n/a'}, warmthLowBandRatio=${vadMetrics.warmthLowBandRatio ?? 'n/a'}, paceSpreadPct=${vadMetrics.paceVariabilityPct ?? 'n/a'}%, paceSpikes=${vadMetrics.paceSpikeCount ?? 0}.${vadMetrics.phonation ? ` Phonation estimate: dominantOnset=${vadMetrics.phonation.dominantOnset ?? 'n/a'} (soft=${vadMetrics.phonation.counts.soft}, hard=${vadMetrics.phonation.counts.hard}, breathy=${vadMetrics.phonation.counts.breathy}), hnrDb=${vadMetrics.phonation.hnrDbMedian ?? 'n/a'}.` : ''}${qualityWarn}`
    : '';
  return `Act as an experienced 1-on-1 Voice, Resonance & Executive Presence Coach (broadcast/journalism standard) listening carefully to "${userSpeaker}". Focus ONLY on vocal delivery, audible resonance changes between timestamps, audible breaths, articulation, pace stability under objection/pressure, pauses, intonation, monotony vs modulation, audible filler words ("yyy", "eee", "no", word repeats), and energy at sentence endings.${dspHint}
Voice Scoring Anchors (1.0-5.0 step 0.5, null without clear audible evidence; NEVER inflate scores out of politeness):
- 1.0–2.0: Frequent swallowed endings, rushed pace/monotony or hard glottal strain obscuring key words.
- 2.5–3.5: Intelligible everyday speech, but recurring ending fades, uptalk, or missing rhetorical pauses under pressure.
- 4.0–4.5: Crisp articulation, intentional pauses >= 600 ms before key numbers/points, stable relaxed resonance.
- 5.0: Broadcast-grade clarity, effortless modulation, grounded cadence on every key decision.
Return STRICT JSON with key:
- voiceCoach: {
    status: "evaluated" or "not_evaluated",
    objectiveMeasurements: { fillerWordCount (integer count of audible filler words/hesitations heard in audio) },
    subjectiveObservations: {
      dictionScore (1.0-5.0),
      intonationScore (1.0-5.0),
      sentenceEndingsQualityScore (1.0-5.0),
      timbreScore (1.0-5.0, audible clarity and consistency only, or null without evidence),
      timbreSummary (1-2 concise Polish sentences comparing audible tone in two timestamped fragments of this recording, or empty when no pair is available, zero medical diagnosis),
      strengthToKeep (1 concise Polish strength the speaker should preserve),
      motorFixes: [{
        title (Polish vocal/breathing issue name),
        rootCause (testable hypothesis, no anatomical claims or diagnosis),
        drill (concrete 1-minute vocal/breathing exercise),
        targetCue (short verbal anchor before speaking)
      }] (at most 2 top fixes; only gentle retries using a comfortable voice, a pause or clearer articulation),
      phonationOnset: { dominant ("soft" | "hard" | "breathy"), examples: [{ time ("MM:SS"), type ("soft" | "hard" | "breathy") }] (0-5 phrase starts) },
      notes (array of 0-5 concrete Polish observations formatted strictly as "MM:SS–MM:SS – observation" relative to this clip)
    }
  }
Include strengthTimeMs in local clip time, or null without evidence. Use natural relaxed delivery. Describe audible signals only. Physical causes are unverified hypotheses. Return not_evaluated and null scores on noisy clips. Include events with local startMs/endMs for clearly audible evidence, following the clip instructions. Mark ASR uncertainty, never penalize a national accent. Use [] without proof.
Rules: NEVER recommend speaking lower, lowering the pitch or register, a "deeper" voice to sound more serious or authoritative, or pressing/forcing the larynx; work within the speaker's natural range. Zero medical diagnoses.`;
}

function wholeWord(keyword) {
  const escaped = keyword.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'u');
}

export function inferProfileFromMetadata({
  explicitProfile = null,
  title = '',
  fileName = '',
  attendees = [],
  rules = {
    onedynamics: ['onedynamics', 'one dynamics', '1d'],
    alfavox: ['alfavox', 'alfavox.pl'],
    prywatne: ['prywatne', 'private', 'trening', 'diary']
  }
} = {}) {
  if (explicitProfile) {
    const norm = normalizeProfileId(explicitProfile);
    if (norm) return { profileId: norm, ambiguous: false, confidence: 1.0 };
  }
  const haystack = [title, fileName, ...(Array.isArray(attendees) ? attendees : [])]
    .join(' ')
    .toLowerCase();

  const matches = [];
  for (const [prof, keywords] of Object.entries(rules)) {
    // Whole words only: a short keyword such as "1d" must not match inside a file id ("7f1de2"),
    // which would file the recording into a work profile without asking.
    if (keywords.some(k => wholeWord(k).test(haystack))) {
      matches.push(prof);
    }
  }
  if (matches.length === 1) {
    return { profileId: matches[0], ambiguous: false, confidence: 0.9 };
  }
  return { profileId: null, ambiguous: true, confidence: 0, matchedCandidates: matches };
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (err) { return err?.code === 'EPERM'; }
}

export class CoachOrchestrator {
  constructor({
    budgetGuard,
    vault,
    provider = new MockOfflineProvider(),
    audioProvider = null,
    stateDir,
    notionSyncFn = null,
    onProgressUpdated = null,
    assessPronunciation = assessWithAzureSpeech,
    mediaConvertFn = extractAudioTrackWithWmf
  } = {}) {
    if (!budgetGuard) throw Error('coach_orchestrator_budget_guard_required');
    if (!vault) throw Error('coach_orchestrator_vault_required');
    this.budgetGuard = budgetGuard;
    this.vault = vault;
    this.provider = provider;
    this.audioProvider = audioProvider;
    this.stateDir = stateDir ? path.resolve(stateDir) : null;
    this.notionSyncFn = notionSyncFn;
    this.onProgressUpdated = onProgressUpdated;
    this.mediaConvertFn = mediaConvertFn;
    this.assessPronunciation=assessPronunciation;
    this.activeJobs = new Set();
    this.queueMigration = this._protectLegacyQueue();
  }

  _writeJobPointer(filePath, state) {
    const tmp = filePath + '.' + crypto.randomUUID() + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2), {flag:'wx',encoding:'utf8',mode:0o600});
      fs.renameSync(tmp,filePath);
    } finally { fs.rmSync(tmp,{force:true}); }
  }

  _protectLegacyQueue() {
    const result={migrated:0,unavailable:0};
    if(!this.stateDir || !fs.existsSync(this.stateDir))return result;
    let entries;
    try { entries=fs.readdirSync(this.stateDir,{withFileTypes:true}); }
    catch { result.unavailable++; return result; }
    for(const entry of entries){
      if(!entry.isFile() || !entry.name.endsWith('.state.json'))continue;
      try {
        const jobId=entry.name.slice(0,-11);
        if(!/^[a-zA-Z0-9._-]+$/.test(jobId))throw Error('invalid_job_id');
        const file=path.join(this.stateDir,entry.name);
        const original=fs.readFileSync(file,'utf8');
        const st=JSON.parse(original);
        if(st.sealed || !['queued_batch','running'].includes(st.status))continue;
        if(st.status==='running' && isProcessAlive(st.pid))continue;
        const profileId=normalizeProfileId(st.profileId);
        if(!profileId)throw Error('unknown_queue_profile');
        const record={profileId,kind:'job_state',recordId:jobId};
        const payload={...st,profileId};
        const previous=this.vault.readEncryptedRecord(record);
        if(previous==null)this.vault.saveEncryptedRecord({...record,payload});
        // Leave the only recoverable source intact on an unreadable vault or a conflicting write.
        if(JSON.stringify(this.vault.readEncryptedRecord(record))!==JSON.stringify(payload) ||
           fs.readFileSync(file,'utf8')!==original)throw Error('queue_verify_failed');
        this._writeJobPointer(file,{status:st.status,profileId,sealed:true,updatedAtUtc:st.updatedAtUtc||new Date().toISOString()});
        result.migrated++;
      } catch { result.unavailable++; }
    }
    return result;
  }

  _isPaid() {
    return [this.provider, this.audioProvider].some(p => p && p.providerName !== 'mock_offline');
  }

  _readJobState(jobId) {
    try {
      if(!/^[a-zA-Z0-9._-]+$/.test(jobId)) return null;
      const st=JSON.parse(fs.readFileSync(path.join(this.stateDir, jobId+'.state.json'),'utf8'));
      if(!st.sealed)return ['queued_batch','running'].includes(st.status)?null:st;
      const payload=this.vault.readEncryptedRecord({profileId:st.profileId,kind:'job_state',recordId:jobId});
      return payload?.profileId===st.profileId ? payload : null;
    } catch { return null; }
  }

  // A run is recorded before it starts and forgotten when it ends in any way. What is left behind
  // was cut off by a crash or restart. The inputs hold transcript text, so they live in the vault.
  async runPipeline(args = {}) {
    const { signal = null, ...inputs } = args;
    const jobId = inputs.jobId || crypto.randomUUID();
    const attribution = inferProfileFromMetadata({
      explicitProfile: inputs.explicitProfile,
      title: inputs.title,
      fileName: inputs.audioFilePath ? path.basename(inputs.audioFilePath) : '',
      attendees: inputs.attendees
    });
    const profileId = attribution.ambiguous ? null : attribution.profileId;
    if (!this.stateDir || !profileId || signal?.aborted) return this._runStages({ ...inputs, jobId, signal });

    const recordId = `${inputs.meetingId}_${jobId}`;
    this.vault.saveEncryptedRecord({ profileId, kind: 'jobs', recordId, payload: { ...inputs, jobId } });
    this._saveJobState(jobId, {
      status: 'running', profileId, recordId, meetingId: inputs.meetingId,
      title: inputs.title || inputs.meetingId, paid: this._isPaid(), pid: process.pid
    });
    this.activeJobs.add(jobId);
    try {
      return await this._runStages({ ...inputs, jobId, signal });
    } finally {
      this.activeJobs.delete(jobId);
      this.vault.deleteEncryptedRecord({ profileId, kind: 'jobs', recordId });
      // A stage that returned without writing its own outcome must not look interrupted.
      if (this._readJobState(jobId)?.status === 'running') this._saveJobState(jobId, { status: 'ended', profileId });
    }
  }

  listInterruptedJobs({ profileId = null } = {}) {
    if (!this.stateDir || !fs.existsSync(this.stateDir)) return [];
    const out = [];
    for (const file of fs.readdirSync(this.stateDir)) {
      if (!file.endsWith('.state.json')) continue;
      const jobId = file.replace(/\.state\.json$/, '');
      const st = this._readJobState(jobId);
      if (st?.status !== 'running' || this.activeJobs.has(jobId)) continue;
      // Another live process (a second window) may still be working on it.
      if (st.pid !== process.pid && isProcessAlive(st.pid)) continue;
      if (profileId && st.profileId !== profileId) continue;
      out.push({ jobId, meetingId: st.meetingId, title: st.title, profileId: st.profileId, paid: Boolean(st.paid), updatedAtUtc: st.updatedAtUtc });
    }
    return out;
  }

  async resumeJob({ jobId } = {}) {
    const job = this.listInterruptedJobs().find(j => j.jobId === jobId);
    if (!job) throw Error('interrupted_job_not_found');
    const st = this._readJobState(jobId);
    const inputs = this.vault.readEncryptedRecord({ profileId: st.profileId, kind: 'jobs', recordId: st.recordId });
    if (!inputs) throw Error('interrupted_job_inputs_missing');
    if (inputs.audioFilePath && !fs.existsSync(inputs.audioFilePath)) throw Error('interrupted_job_audio_missing');
    return this.runPipeline(inputs);
  }

  discardJob({ jobId } = {}) {
    const job = this.listInterruptedJobs().find(j => j.jobId === jobId);
    if (!job) throw Error('interrupted_job_not_found');
    const st = this._readJobState(jobId);
    this.vault.deleteEncryptedRecord({ profileId: st.profileId, kind: 'jobs', recordId: st.recordId });
    this._saveJobState(jobId, { status: 'cancelled', profileId: st.profileId });
  }

  // After a restart: free (offline) jobs run again by themselves; paid ones wait for the user.
  async resumeInterruptedJobs() {
    const resumed = [];
    const waiting = [];
    for (const job of this.listInterruptedJobs()) {
      if (job.paid || this._isPaid()) { waiting.push(job.jobId); continue; }
      try { await this.resumeJob({ jobId: job.jobId }); resumed.push(job.jobId); } catch { waiting.push(job.jobId); }
    }
    return { resumed, waiting };
  }

  _saveJobState(jobId, state) {
    if (!this.stateDir) return;
    fs.mkdirSync(this.stateDir, { recursive: true });
    if(!/^[a-zA-Z0-9._-]+$/.test(jobId)) throw Error('invalid_job_id');
    const filePath = path.join(this.stateDir, jobId+'.state.json');
    if(state.profileId && ['running','queued_batch'].includes(state.status)){
      this.vault.saveEncryptedRecord({profileId:state.profileId,kind:'job_state',recordId:jobId,payload:{...state,updatedAtUtc:new Date().toISOString()}});
      state={status:state.status,profileId:state.profileId,sealed:true};
    } else {
      state={status:state.status,profileId:state.profileId};
    }
    this._writeJobPointer(filePath,{...state,updatedAtUtc:new Date().toISOString()});
    if(!state.sealed && state.profileId)this.vault.deleteEncryptedRecord({profileId:state.profileId,kind:'job_state',recordId:jobId});
  }

  _finalize(report, review, windows, turns, spans, language, transcriptText, independent=null) {
    if(independent)report.independentReview=independent;
    for(const moment of report.lesson?.moments||[]){
      const w=windows.find(x=>x.turnId===moment.turnId);
      if(w)moment.wordDiagnostics=wordDiagnostics(w);
    }
    enrichReview(report,review?.coverage,review?.rawReport?.voiceCoach,windows,turns,spans);
    alignOnsets(report,spans,windows);
    report.language=language||'pl';
    this._getLatestVaultReport(report.profileId,report);
    report.focusPlan??=buildFocusPlan(report);
    report.crossCorrelation = buildCoachCrossCorrelation({
      report,
      windows,
      turns,
      acousticMetrics: report.voiceCoach?.objectiveMeasurements || null
    });
    if (report.lesson && report.crossCorrelation?.primaryMechanism) {
      report.lesson.primaryMechanism = report.crossCorrelation.primaryMechanism;
    } else if (report.lesson && !report.lesson.primaryMechanism) {
      report.lesson.primaryMechanism = report.lesson.mechanism || report.executiveCoach?.dominantHabit?.name || null;
    }
    const result=safeForDelivery(report);
    if(result.audioCoverage && result.evidence){
      const c=result.evidence.notes;
      const signals=result.voiceReview?.signals||[];
      const anchored=signals.filter(e=>e.turnId&&e.source!=='audio_only').length;
      const submitted=Math.max(c.total,result.audioCoverage.submittedNotes||0);
      result.evidence.notes={total:submitted+Math.max(signals.length,result.audioCoverage.submittedEvents||0),
        anchored:c.anchored+anchored};
    }
    result.quality=auditCoachReportQuality(result,{transcriptText,durationMs:result.sourceDurationMs});
    return result;
  }

  _baseline(profileId) {
    const kind='voice_baseline';
    const id=this.vault.listProfileRecordIds({profileId,kind}).sort().at(-1);
    if(!id) return null;
    const base=this.vault.readEncryptedRecord({profileId,kind,recordId:id});
    if (!base?.map) return null;
    const trials = Array.isArray(base.trials) ? base.trials : [];
    const usableCount = trials.filter(t => t?.qualityGrade !== 'poor').length;
    if (trials.length > 0 && usableCount < Math.min(2, trials.length)) return null;
    return base;
  }

  _getLatestVaultReport(profileId, current=null, filter=null) {
    try {
      const ids = this.vault.listProfileRecordIds({ profileId, kind: 'reports' });
      const recs = [];
      for (const id of ids) {
        if (String(id).startsWith('__')) continue;
        try {
          const rec = this.vault.readEncryptedRecord({ profileId, kind: 'reports', recordId: id });
          const r=rec?.report;
          if(!r || r.profileId && r.profileId!==profileId)continue;
          if(filter && (r.meetingId===filter.meetingId || r.isSimulation || r.voiceCoach?.audioQualityBlocked ||
            r.audioCoverage?.complete===false || r.language && r.language!==filter.language ||
            r.analysisMode && r.analysisMode!==filter.mode))continue;
          recs.push({...safeForDelivery(r),meetingGroup:meetingGroup(rec.title)});
        } catch {}
      }
      if(current){
        current.memory=lessonMemory(current,recs,this._baseline(profileId));
        current.focusPlan=buildFocusPlan(current,recs);
      }
      if (!recs.length) return null;
      recs.sort((a, b) => String(a.generatedAtUtc || '').localeCompare(String(b.generatedAtUtc || '')));
      return recs[recs.length - 1];
    } catch {
      return null;
    }
  }

  _loadPreviousCoachContext(profileId,filter) {
    const latest = this._getLatestVaultReport(profileId,null,filter);
    if (!latest) return '';
    const parts = [];
    if (latest.executiveCoach?.dominantHabit?.name) {
      parts.push(`Main habit=${latest.executiveCoach.dominantHabit.name}`);
    }
    const imps = (latest.postMeetingSummary?.topImprovements || []).slice(0, 3);
    if (imps.length) parts.push(`Goals=${imps.join('; ')}`);
    if (latest.postMeetingSummary?.nextDayDrill) parts.push(`Drill=${latest.postMeetingSummary.nextDayDrill}`);
    return parts.join(' | ').slice(0, 500);
  }

  async _runStages({
    jobId = crypto.randomUUID(),
    meetingId,
    title = '',
    attendees = [],
    explicitProfile = null,
    recordingConsent = false,
    cloudAiAuthorized = false,
    allowNotionSync = false,
    audioFilePath = null,
    spanMappings = null, sourceDurationMs = null, sourceIntervals = [],
    transcriptText = '',
    userSpeaker = null,
    language = 'pl',
    mode = 'audio_plus_transcript',
    executionMode = 'batch', deepReview = false, wordTimes = null, azureConsent=false,
    isPoc = false,
    retentionDays = 7,
    signal = null
  } = {}) {
    const checkCancel = () => {
      if (signal?.aborted) {
        this._saveJobState(jobId, { status: 'cancelled', stage: 'aborted' });
        const err = Error('coach_job_cancelled');
        err.code = 'cancelled';
        throw err;
      }
    };

    checkCancel();

    // Stage 1-2: Client / Profile Attribution
    const profRes = inferProfileFromMetadata({
      explicitProfile,
      title,
      fileName: audioFilePath ? path.basename(audioFilePath) : '',
      attendees
    });
    if (profRes.ambiguous || !profRes.profileId) {
      this._saveJobState(jobId, { status: 'blocked_ambiguous_billing', stage: 2 });
      return {
        status: 'blocked_ambiguous_billing',
        jobId,
        meetingId,
        reason: 'ambiguous_client_profile_selection_required'
      };
    }
    const profileId = profRes.profileId;

    // Stage 3: Recording & Cloud AI Consent Gate
    const dest = mode === 'offline_local' ? 'local' : 'cloud_ai';
    const perm = this.vault.checkProcessingPermission({
      profileId,
      recordingConsent,
      cloudAiAuthorized,
      targetDestination: dest
    });
    if (!perm.allowed) {
      this._saveJobState(jobId, { status: 'blocked_consent', reason: perm.reason, profileId });
      return { status: 'blocked_consent', jobId, meetingId, profileId, reason: perm.reason };
    }

    checkCancel();

    // A meeting recording with several identified speakers must not be attributed
    // to the selected person unless a speaker-specific slice was supplied.
    const speakerTurns = extractSpeakerTurnSpans(transcriptText);
    const identifiedSpeakers = new Set(speakerTurns.map(t => String(t.speaker || '').trim().toLowerCase()).filter(Boolean));
    if (!userSpeaker) {
      userSpeaker = identifiedSpeakers.size === 1
        ? speakerTurns.find(t => t.speaker).speaker
        : (identifiedSpeakers.has('iwo') ? 'Iwo' : '');
    }
    if (audioFilePath && mode !== 'text_only' && mode !== 'pdf_only'
      && identifiedSpeakers.size > 1 && !(Array.isArray(spanMappings) && spanMappings.length > 0)) {
      this._saveJobState(jobId, { status: 'blocked_speaker_isolation', profileId });
      return { status: 'blocked_speaker_isolation', jobId, meetingId, profileId, reason: 'speaker_specific_audio_required' };
    }

    // Stage 4-9: Audio Acquisition + Transcript + VAD + Clips + Quality Check
    let audioMeta = null;
    let vad = null, pcmObj=null;
    if (audioFilePath && mode !== 'text_only' && mode !== 'pdf_only') {
      audioMeta = ingestManualMediaFile({ filePath: audioFilePath });
      pcmObj = audioMeta.format === 'wav' ? readWavPcm16FromFile(audioMeta.filePath, audioMeta.sampleRateHz) : null;
      if (!pcmObj && this.mediaConvertFn) {
        const tmpWavDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-coach-dsp-'));
        const tmpWav = path.join(tmpWavDir, 'decoded.wav');
        try {
          await this.mediaConvertFn({ inputPath: audioMeta.filePath, outputWavPath: tmpWav });
          pcmObj = readWavPcm16FromFile(tmpWav, 16000);
        } catch {
          pcmObj = null;
        } finally {
          try { fs.rmSync(tmpWavDir, { recursive: true, force: true }); } catch {}
        }
      }
      if (pcmObj?.samples) {
        vad = computeVadAndAcoustics({ pcm16Samples: pcmObj.samples, sampleRateHz: pcmObj.sampleRateHz,cutPointsMs:spanMappings?.slice(1).map(s=>s.slicedStartMs) || [] });
        if(!spanMappings?.length) vad.objectiveMetrics.segments=vad.segments;
      }
    }

    const effectiveMode = !audioMeta ? (mode === 'pdf_only' ? 'pdf_only' : 'text_only') : mode;
    const durationMs = pcmObj?.samples?.length ? Math.round(pcmObj.samples.length*1000/pcmObj.sampleRateHz) : audioMeta?.durationMs || 0;
    sourceDurationMs = spanMappings?.length ? (sourceDurationMs || 0) : durationMs || sourceDurationMs || 0;
    const allTurns=timeline(speakerTurns,userSpeaker,sourceDurationMs,sourceIntervals);
    if(audioMeta && identifiedSpeakers.size && !allTurns.some(t=>t.mine)){
      return {status:'blocked_speaker_isolation',reason:'speaker_selection_invalid',profileId,jobId,meetingId};
    }
    const windows = allTurns.filter(t=>t.mine && t.startMs!=null && t.endMs>t.startMs).flatMap(t=>{
      const sp=spanMappings?.find(s=>s.originalStartMs<=t.startMs && t.startMs<s.originalEndMs);
      if(spanMappings?.length && !sp) return [];
      const offset=sp ? sp.slicedStartMs-sp.originalStartMs : 0;
      const sourceEndMs=sp ? Math.min(t.endMs,sp.originalEndMs) : t.endMs;
      const localStartMs=t.startMs+offset, localEndMs=Math.min(sourceEndMs+offset,sp?.slicedEndMs??durationMs);
      return localEndMs>localStartMs ? [{turnId:t.turnId,text:t.text,localStartMs,localEndMs,sourceStartMs:t.startMs,sourceEndMs}] : [];
    });
    const terraTranscriptText = allTurns.length
      ? allTurns.map(t=>{
          const ts=Number.isFinite(t.startMs)?` ${String(Math.floor(t.startMs/60000)).padStart(2,'0')}:${String(Math.floor(t.startMs/1000)%60).padStart(2,'0')}`:'';
          return `[${t.turnId}${t.mine?' | TARGET':''}] ${t.speaker||'Speaker'}${ts}: ${t.text}`;
        }).join('\n')
      : transcriptText;
    if(audioMeta && wordTimes?.length)alignWordTimes(windows,wordTimes);
    const wordsText=allTurns.filter(t=>t.mine).map(t=>t.text).join(' ');
    const timed=windows.filter(w=>w.localEndMs>w.localStartMs && w.text.trim());
    const words=w=>w.text.trim().split(/\s+/).length;
    const lengthMs=w=>w.localEndMs-w.localStartMs;
    const timedMs=timed.reduce((n,w)=>n+lengthMs(w),0);
    const count=timedMs?timed.reduce((n,w)=>n+words(w),0):wordsText.trim().split(/\s+/).filter(Boolean).length;
    const estimate=audioMeta && count && (timedMs || durationMs) ? Math.round(count*60000/(timedMs || durationMs)):null;
    const rates=timed.filter(w=>lengthMs(w)>=2000&&lengthMs(w)<=90000&&words(w)>=4)
      .map(w=>words(w)*60000/lengthMs(w)).filter(v=>v>=40&&v<=320);
    const avg=rates.length?rates.reduce((a,b)=>a+b,0)/rates.length:0;
    const acousticWithPace=vad?.objectiveMetrics || (estimate>0&&estimate<=320)
      ? {...vad?.objectiveMetrics,...(estimate>0&&estimate<=320?{paceWpm:estimate,paceSource:'transcript'}:{}),
        ...(rates.length>=2?{paceWpmStdDev:Math.round(Math.sqrt(rates.reduce((n,v)=>n+(v-avg)**2,0)/rates.length))}:{})}:null;
    const canPlan=audioMeta && typeof (this.audioProvider||this.provider)?.analyzeAudioPlan==='function';
    const plan=canPlan ? audioPlan(durationMs,vad?.pauseRangesMs||[],windows,deepReview===true,pcmObj?.sampleRateHz||16000) : null;
    if(plan && !pcmObj?.samples?.length && (plan.length>1||!['mp3','m4a','ogg','webm'].includes(audioMeta.format)))
      throw Error('audio_decode_required');
    const clips=plan?.filter(c=>c.kind==='overview') || (audioMeta && durationMs > 0
      ? splitAudioIntoClips({ durationMs, pauseRangesMs: vad?.pauseRangesMs || [] })
      : [{ clipIndex: 0, startMs: 0, endMs: durationMs, toOriginalMs: x => x }]);
    const sendAudio=async(provider)=>{
      if(!plan)return provider.analyzeAudioClip({filePath:audioMeta.filePath,transcriptText:transcriptText.slice(0,12000),
        mode:executionMode,responseSchema:AUDIO_SCHEMA,instruction:buildHybridAstraInstruction({userSpeaker,vadMetrics:vad?.objectiveMetrics})});
      return provider.analyzeAudioPlan({plan,mode:executionMode,checkCancel,inputFor:clip=>{
        const context=contextForClip(clip,windows,transcriptText,language);
        return {filePath:audioMeta.filePath,bytes:pcmObj?clipWav(pcmObj,clip):null,transcriptText:context.transcriptText,
          responseSchema:AUDIO_SCHEMA,instruction:buildHybridAstraInstruction({userSpeaker,vadMetrics:clips.length===1&&clip.kind==='overview'?vad?.objectiveMetrics:null})+context.hint};
      }});
    };

    const contentHash = crypto
      .createHash('sha256')
      .update(`${audioMeta?.contentSha256 || 'no-audio'}:${crypto.createHash('sha256').update(transcriptText).digest('hex')}`)
      .update(JSON.stringify([profileId,userSpeaker,language,Boolean(deepReview),azureConsent===true,effectiveMode,windows.map(w=>w.words??null)]))
      .digest('hex');

    // Stage 10-11: Pre-Estimate & Budget Reservation
    const isHybridAudioAndText = (
      effectiveMode !== 'text_only'
      && effectiveMode !== 'pdf_only'
      && Boolean(transcriptText.trim())
      && Boolean(this.audioProvider)
      && Boolean(this.provider)
      && this.provider.providerName !== 'mock_offline'
      && this.audioProvider.providerName !== 'mock_offline'
    );
    const activeProvider = (effectiveMode !== 'text_only' && effectiveMode !== 'pdf_only' && this.audioProvider)
      ? this.audioProvider
      : this.provider;

    const textModelId = this.budgetGuard.config.defaults.defaultTextModelId;
    const audioModelId = this.budgetGuard.config.defaults.defaultAudioModelId;
    const modelId = effectiveMode === 'text_only' || effectiveMode === 'pdf_only' || activeProvider.providerName === 'mock_offline'
      ? textModelId
      : audioModelId;

    const audioMinutesTotal = audioMeta ? Math.max(0.1, durationMs / 60_000) : 0;
    const est = preEstimateCoachCost({
      config: this.budgetGuard.config,
      modelId: effectiveMode === 'text_only' || effectiveMode === 'pdf_only' ? textModelId : audioModelId,
      audioMinutes: effectiveMode === 'text_only' || effectiveMode === 'pdf_only' ? 0 : audioMinutesTotal,
      vadSpeechRatio: 1,
      textInputTokens: Math.max(300, Math.round(transcriptText.length / 4)),
      expectedOutputTokens: 2000,
      mode: executionMode
    });

    const isPaidCloud = activeProvider.providerName !== 'mock_offline';
    if(!isPaidCloud) Object.assign(est,{selectedUsd:0,selectedMicros:0,basis:'offline'});
    let reservationId = null;
    let terraReservationId = null;
    if (isPaidCloud && isHybridAudioAndText) {
      const terraResv = this.budgetGuard.reserve({
        meetingId,
        contentHash: `${contentHash}:terra`, allowDuplicate:true,
        modelId: textModelId,
        audioMinutes: 0,
        textInputTokens: Math.max(400, Math.round(transcriptText.length / 4)),
        maxOutputTokens: 4500,
        mode: 'sync',
        isPoc
      });
      if (!terraResv.allowed) {
        this._saveJobState(jobId, { status: 'paused', reason: terraResv.reason, profileId });
        return {
          status: terraResv.reason === 'paused_live_reserve' ? 'paused_live_reserve' : 'blocked_budget',
          jobId,
          meetingId,
          profileId,
          reason: terraResv.reason,
          estimate: est
        };
      }
      terraReservationId = terraResv.reservationId;

      const astraResv = this.budgetGuard.reserve({
        meetingId,
        contentHash: `${contentHash}:astra`,
        modelId: audioModelId,
        audioMinutes: audioMinutesTotal,
        audioPlan:plan, textInputTokens:plan?6200:Math.max(300, Math.round(Math.min(12000, transcriptText.length) / 4)),
        maxOutputTokens: 6000,
        mode: executionMode,
        isPoc
      });
      if (!astraResv.allowed) {
        this.budgetGuard.settle({ reservationId: terraReservationId, failed: true, errorCode: "cancelled_before_send" });
        this._saveJobState(jobId, { status: 'paused', reason: astraResv.reason, profileId });
        return {
          status: astraResv.reason === 'paused_live_reserve' ? 'paused_live_reserve' : 'blocked_budget',
          jobId,
          meetingId,
          profileId,
          reason: astraResv.reason,
          estimate: est
        };
      }
      reservationId = astraResv.reservationId;
      est.selectedMicros=terraResv.estimate.micros+astraResv.estimate.micros;
      est.selectedUsd=est.selectedMicros/1e6;
      est.basis='reserved_both_models';
    } else if (isPaidCloud) {
      const resv = this.budgetGuard.reserve({
        meetingId,
        contentHash,
        modelId,
        audioMinutes: effectiveMode === 'text_only' || effectiveMode === 'pdf_only' ? 0 : audioMinutesTotal,
        audioPlan:plan,textInputTokens:plan?6200:Math.max(300, Math.round(transcriptText.length / 4)),
        maxOutputTokens: audioMeta?6000:4500,
        mode: audioMeta?executionMode:'sync',
        isPoc
      });
      if (!resv.allowed) {
        this._saveJobState(jobId, { status: 'paused', reason: resv.reason, profileId });
        return {
          status: resv.reason === 'paused_live_reserve' ? 'paused_live_reserve' : 'blocked_budget',
          jobId,
          meetingId,
          profileId,
          reason: resv.reason,
          estimate: est
        };
      }
      reservationId = resv.reservationId;
      est.selectedUsd=resv.reservedUsd;
      est.selectedMicros=resv.estimate.micros;
      est.basis='reserved';
    }

    // Stage 12-13: Analysis + Anti-Hallucination Validation
    let aiResult;
    let terraUsage = null;
    let audioReview=null,independent=null;
    let sentAudio=false, sentText=false;
    try {
      checkCancel();
      if (isPaidCloud && isHybridAudioAndText) {
        const continuityHint = this._loadPreviousCoachContext(profileId,{meetingId,language,mode:effectiveMode});
        sentText=true;
        const terraOut = await this.provider.analyze({
          transcriptText: terraTranscriptText,
          instruction: buildHybridTerraInstruction({ userSpeaker, language, continuityHint, meetingType: meetingGroup(title) }),
          responseSchema: TERRA_REPORT_JSON_SCHEMA
        });
        terraUsage = terraOut?.usage || null;
        this.budgetGuard.settle({ reservationId: terraReservationId, usage: terraUsage, failed: false, reportId: `${meetingId}-terra` });
        terraReservationId = null;

        checkCancel();
        const personalBase=this._baseline(profileId);
        measureCandidates(windows,pcmObj,terraOut.rawReport,personalBase);
        if(deepReview||wordTimes?.length||azureConsent===true)measureTurns(windows,pcmObj,allTurns,personalBase);
        prioritizeTurns(windows,allTurns,terraOut.rawReport,vad?.segments||[]);
        selectReplays(plan,windows);
        if(azureConsent===true&&cloudAiAuthorized===true&&recordingConsent===true){
          independent=await independentReview({consent:true,pcm:pcmObj,windows,language,metrics:vad?.objectiveMetrics,
            assess:this.assessPronunciation,clipWav,checkCancel});
        }
        checkCancel();
        sentAudio=true;
        const astraOut = await sendAudio(this.audioProvider);
        audioReview=astraOut;
        if (astraOut?.queued) {
          const queuedState = {
            status: 'queued_batch',
            batchId: astraOut.batchId,plan:astraOut.plan,uploadedFileIds:astraOut.uploadedFileIds,sourceIntervals,
            batchStatus: astraOut.batchStatus || 'validating',
            inputFileId: astraOut.inputFileId || null,
            uploadedFileId: astraOut.uploadedFileId || null,
            reservationId, deepReview, independent,
            profileId,
            meetingId,
            title: title || meetingId,
            userSpeaker,
            effectiveMode,
            durationMs,
            audioDurationMinutes: audioMeta?.durationMinutes ?? null,
            clipsCount: clips.length,
            spanMappings,
            transcriptText,
            vadMetrics: vad?.objectiveMetrics || null, windows, sourceDurationMs, language,
            acousticWithPace, terraRawReport: terraOut?.rawReport || {},
            estimate: est,
            allowNotionSync: Boolean(allowNotionSync)
          };
          this._saveJobState(jobId, queuedState);
          return {
            status: 'queued_batch',
            jobId,
            batchId: astraOut.batchId,
            batchStatus: queuedState.batchStatus,
            inputFileId: astraOut.inputFileId || null,
            uploadedFileId: astraOut.uploadedFileId || null,
            meetingId,
            profileId,
            estimate: est
          };
        }
        applyTimings(windows,astraOut,vad?.objectiveMetrics);
        aiResult = {
          provider: astraOut?.provider || null, modelId: astraOut?.modelId || null,
          rawReport: mergeAudio(terraOut?.rawReport,astraOut?.rawReport?.voiceCoach,spanMappings,windows,vad?.objectiveMetrics,durationMs),
          usage: astraOut?.usage || null
        };
      } else if (activeProvider.providerName === 'mock_offline') {
        aiResult = await activeProvider.analyze({
          mode: effectiveMode,
          transcriptText,
          speakerLabel: userSpeaker,
          language,
          clip: clips[0],
          acousticMetrics: vad?.objectiveMetrics || null
        });
        if (pcmObj && windows.length) {
          measureCandidates(windows, pcmObj, aiResult?.rawReport, this._baseline(profileId));
        }
      } else if (effectiveMode === 'text_only' || effectiveMode === 'pdf_only') {
        const continuityHint = this._loadPreviousCoachContext(profileId,{meetingId,language,mode:effectiveMode});
        sentText=true;
        aiResult = await activeProvider.analyze({
          transcriptText: terraTranscriptText,
          instruction: buildHybridTerraInstruction({ userSpeaker, language, continuityHint, meetingType: meetingGroup(title) }),
          responseSchema: TERRA_REPORT_JSON_SCHEMA
        });
      } else {
        if (pcmObj && windows.length) {
          measureCandidates(windows, pcmObj, null, this._baseline(profileId));
        }
        prioritizeTurns(windows,allTurns,null,vad?.segments||[]);
        selectReplays(plan,windows);
        sentAudio=true;
        audioReview = await sendAudio(activeProvider);
        applyTimings(windows,audioReview,vad?.objectiveMetrics);
        aiResult=audioReview.queued?audioReview:{...audioReview,rawReport:mergeAudio(null,audioReview.rawReport?.voiceCoach,spanMappings,windows,vad?.objectiveMetrics,durationMs)};
        if (aiResult?.queued) {
          const queuedState = {
            status: 'queued_batch',
            batchId: aiResult.batchId,plan:aiResult.plan,uploadedFileIds:aiResult.uploadedFileIds,sourceIntervals,
            batchStatus: aiResult.batchStatus || 'validating',
            inputFileId: aiResult.inputFileId || null,
            uploadedFileId: aiResult.uploadedFileId || null,
            reservationId,
            profileId,
            meetingId,
            title: title || meetingId,
            userSpeaker,
            effectiveMode,
            durationMs,
            audioDurationMinutes: audioMeta?.durationMinutes ?? null,
            clipsCount: clips.length,
            spanMappings,
            transcriptText,
            vadMetrics: vad?.objectiveMetrics || null, windows, sourceDurationMs, language,
            acousticWithPace, terraRawReport: null,
            estimate: est,
            allowNotionSync: Boolean(allowNotionSync)
          };
          this._saveJobState(jobId, queuedState);
          return {
            status: 'queued_batch',
            jobId,
            batchId: aiResult.batchId,
            batchStatus: queuedState.batchStatus,
            inputFileId: aiResult.inputFileId || null,
            uploadedFileId: aiResult.uploadedFileId || null,
            meetingId,
            profileId,
            estimate: est
          };
        }
      }
      checkCancel();
    } catch (err) {
      if (terraReservationId) {
        this.budgetGuard.settle({
          reservationId: terraReservationId,
          failed: true,
          httpStatus: err?.httpStatus ?? null,
          errorCode: !sentText ? "cancelled_before_send" : err?.errorCode ?? err?.message
        });
      }
      if (reservationId) {
        this.budgetGuard.settle({
          reservationId,
          failed: true,usage:err.partialUsage||aiResult?.usage||null,
          httpStatus: err.partialAudio?null:err?.httpStatus ?? null,
          errorCode: !(isHybridAudioAndText?sentAudio:sentAudio||sentText) ? "cancelled_before_send" : err?.errorCode ?? err?.message
        });
      }
      this._saveJobState(jobId, { status: 'failed', errorCode: err?.message, profileId });
      throw err;
    }

    // Reconcile consumed requests even if subsequent report validation rejects model output.
    if(reservationId){
      this.budgetGuard.settle({reservationId,usage:aiResult?.usage||null,failed:false,reportId:meetingId});
      reservationId=null;
    }
    const pronunciationProfile = analyzeEnglishPronunciationLocal({
      transcriptText,userSpeaker,acousticMetrics:acousticWithPace
    });

    const previousReport = this._getLatestVaultReport(profileId,null,{meetingId,language,mode:effectiveMode});
    const draft = buildLocalCoachDraft({
      meetingId,
      profileId,
      mode: effectiveMode,
      transcriptText,
      userSpeaker,
      durationMs, sourceDurationMs, windows,
      acousticMetrics: activeProvider.providerName === 'mock_offline' && acousticWithPace
        ? { ...acousticWithPace, paceWpm: null, pitchMeanHz: null }
        : acousticWithPace,
      rawAiReport: activeProvider.providerName === 'mock_offline' ? null : (aiResult?.rawReport || null),
      hasAudio: Boolean(audioMeta),
      pronunciationProfile,
      previousReport,
      aiProvider: aiResult?.provider || activeProvider?.providerName || null
    });

    draft.meetingGroup=meetingGroup(title);
    const validatedReport=this._finalize(draft,audioReview,windows,allTurns,spanMappings,language,transcriptText,independent);
    validatedReport.analysisProvider = aiResult?.provider || activeProvider.providerName || null;
    validatedReport.analysisModelId = typeof aiResult?.modelId === 'string' ? aiResult.modelId : null;


    // Stage 14: Encrypted Storage
    const vaultPath = this.vault.saveEncryptedRecord({
      profileId,
      kind: 'reports',
      recordId: `${meetingId}_${validatedReport.reportId}`,
      payload: {
        title: title || meetingId,
        estimate: est,
        speakerMinutesAnalyzed: audioMeta ? audioMeta.durationMinutes : null,
        clipsCount: clips.length,
        report: validatedReport
      }
    });

    // Stage 15: Explicit Opt-in Notion Sync
    let notionSynced = false;
    if (allowNotionSync && typeof this.notionSyncFn === 'function') {
      await this.notionSyncFn({ profileId, meetingId, report: validatedReport });
      notionSynced = true;
    }

    // Stage 16: Update Progress / Training Hook
    if (typeof this.onProgressUpdated === 'function') {
      await this.onProgressUpdated({ profileId, meetingId, report: validatedReport });
    }

    // Stage 17: Retention Purge Check (if zero-day retention requested and no video dir failure)
    if (retentionDays === 0 && audioMeta && path.dirname(audioMeta.filePath).includes('temp')) {
      this.vault.purgeExpiredFiles({ mediaDir: path.dirname(audioMeta.filePath), retentionDays: 0 });
    }

    this._saveJobState(jobId, {
      status: 'completed',
      profileId,
      reportId: validatedReport.reportId,
      estimate: est,
      notionSynced
    });

    return {
      status: 'completed',
      jobId,
      meetingId,
      profileId,
      effectiveMode,
      estimate: est,
      clipsCount: clips.length,
      vadSummary: vad ? { speechRatio: vad.speechRatio, avgPauseMs: vad.objectiveMetrics.avgPauseMs } : null,
      report: validatedReport,
      vaultPath,
      notionSynced
    };
  }

  listQueuedBatchJobs({ profileId = null } = {}) {
    if (!this.stateDir || !fs.existsSync(this.stateDir)) return [];
    const out = [];
    for (const f of fs.readdirSync(this.stateDir)) {
      if (!f.endsWith('.state.json')) continue;
      try {
        const st = this._readJobState(f.slice(0,-11));
        if (st?.status === 'queued_batch' && (!profileId || st.profileId === profileId)) {
          out.push({
            jobId: f.replace(/\.state\.json$/, ''),
            batchId: st.batchId,
            batchStatus: st.batchStatus,
            meetingId: st.meetingId,
            title: st.title,
            profileId: st.profileId,
            updatedAtUtc: st.updatedAtUtc
          });
        }
      } catch {}
    }
    return out.sort((a, b) => String(b.updatedAtUtc || '').localeCompare(String(a.updatedAtUtc || '')));
  }

  async pollBatchJob({ jobId, profileId = null } = {}) {
    if(!jobId || !/^[a-zA-Z0-9._-]+$/.test(jobId))throw Error('invalid_job_id');
    if (!this.stateDir) throw Error('state_dir_required');
    const stateFile = path.join(this.stateDir, `${jobId}.state.json`);
    if (!fs.existsSync(stateFile)) throw Error('batch_job_not_found');
    const st = this._readJobState(jobId);
    if(!st || (profileId && st.profileId!==profileId)) throw Error('batch_state_unavailable');
    if (st.status !== 'queued_batch') return st;

    const batchProvider = this.audioProvider || this.provider;
    if (!batchProvider || typeof batchProvider.fetchBatchResult !== 'function') {
      throw Error('batch_provider_unavailable');
    }
    const fetched = await batchProvider.fetchBatchResult({
      batchId: st.batchId,
      inputFileId: st.inputFileId || null,
      uploadedFileId: st.uploadedFileId || null, uploadedFileIds:st.uploadedFileIds||[],plan:st.plan
    });

    if (!fetched?.completed) {
      if (fetched?.terminal) {
        if (st.reservationId) {
          this.budgetGuard.settle({ reservationId: st.reservationId, failed: true, errorCode: `batch_${fetched.status}` });
        }
        this._saveJobState(jobId, { profileId:st.profileId, status: 'failed', errorCode: `batch_${fetched.status}` });
        return { status: 'failed', jobId, batchId: st.batchId, errorCode: `batch_${fetched.status}` };
      }
      this._saveJobState(jobId, { ...st, batchStatus: fetched?.status || st.batchStatus });
      return { status: 'queued_batch', jobId, batchId: st.batchId, batchStatus: fetched?.status || st.batchStatus };
    }

    if(st.reservationId) this.budgetGuard.settle({reservationId:st.reservationId,usage:fetched.usage||null,failed:false,reportId:st.meetingId});
    applyTimings(st.windows||[],fetched,st.vadMetrics);
    const combinedRaw = mergeAudio(st.terraRawReport || fetched.rawReport,fetched.rawReport?.voiceCoach,st.spanMappings,st.windows||[],st.vadMetrics,st.durationMs);
    const draft = buildLocalCoachDraft({
      meetingId: st.meetingId,
      profileId: st.profileId,
      mode: st.effectiveMode || 'audio_plus_transcript',
      transcriptText: st.transcriptText || '',
      userSpeaker: st.userSpeaker || 'Speaker 1',
      durationMs: st.durationMs || 0, sourceDurationMs: st.sourceDurationMs ?? st.durationMs, windows:st.windows||[],
      acousticMetrics: st.acousticWithPace || st.vadMetrics || null,
      rawAiReport: combinedRaw,
      hasAudio: true,
      previousReport: this._getLatestVaultReport(st.profileId,null,{meetingId:st.meetingId,language:st.language||'pl',mode:st.effectiveMode})
    });
    draft.meetingGroup=meetingGroup(st.title);
    const validatedReport=this._finalize(draft,fetched,st.windows||[],
      timeline(extractSpeakerTurnSpans(st.transcriptText||''),st.userSpeaker,st.sourceDurationMs||st.durationMs,st.sourceIntervals||[]),st.spanMappings,st.language,st.transcriptText||'',st.independent);
    validatedReport.analysisProvider = fetched?.provider || null;
    validatedReport.analysisModelId = typeof fetched?.modelId === 'string' ? fetched.modelId : null;


    const vaultPath = this.vault.saveEncryptedRecord({
      profileId: st.profileId,
      kind: 'reports',
      recordId: `${st.meetingId}_${validatedReport.reportId}`,
      payload: {
        title: st.title || st.meetingId,
        estimate: st.estimate || null,
        speakerMinutesAnalyzed: st.audioDurationMinutes ?? null,
        clipsCount: st.clipsCount || 1,
        report: validatedReport
      }
    });

    let notionSynced = false;
    if (st.allowNotionSync && typeof this.notionSyncFn === 'function') {
      await this.notionSyncFn({ profileId: st.profileId, meetingId: st.meetingId, report: validatedReport });
      notionSynced = true;
    }
    if (typeof this.onProgressUpdated === 'function') {
      await this.onProgressUpdated({ profileId: st.profileId, meetingId: st.meetingId, report: validatedReport });
    }
    this._saveJobState(jobId, {
      status: 'completed',
      profileId: st.profileId,
      reportId: validatedReport.reportId,
      batchId: st.batchId,
      notionSynced
    });
    return { status: 'completed', jobId, batchId: st.batchId, report: validatedReport, vaultPath, notionSynced };
  }
}

