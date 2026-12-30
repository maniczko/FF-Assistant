/**
 * English Pronunciation, Lexical Stress & Polish-L1 Phonological Transfer Coach.
 * Pluggable local phonetic pattern analyzer ($0.00) + optional Azure Speech REST adapter.
 * Never penalizes national accent when intelligibility and stress contrast hold.
 */
import fs from 'node:fs';
import { parseTranscriptTurns, sanitizePlain } from '../productivity/common.mjs';

function extractSimpleTurns(transcriptText) {
  const parsed = parseTranscriptTurns(transcriptText);
  return (Array.isArray(parsed?.turns) ? parsed.turns : []).map(t => {
    const mFf = /^(.+?)\s+(\d{1,2}:\d{2}(?::\d{2})?):\s*(.+)$/.exec(String(t.raw || ''));
    if (mFf) {
      return { speaker: sanitizePlain(mFf[1], 40), text: sanitizePlain(mFf[3], 1000) };
    }
    return { speaker: t.speaker || '', text: t.text || '' };
  });
}

const L1_TARGET_RULES = [
  {
    id: 'th_dental',
    label: 'Głoski międzyzębowe /θ/ i /ð/ (th)',
    pattern: /\b(?:the|this|that|these|those|they|their|there|think|through|three|third|thank|whether|although|without|within)\b/gi,
    tip: 'Lekki dotyk czubka języka o górne zęby bez twardego „t/d” ani „f” — kluczowe w płynnych spójnikach typu „with the”, „through that”.',
    drill: 'Przeczytaj na jednym wydechu 3 razy: "We think these three paths within the week are worth it."'
  },
  {
    id: 'velar_ng',
    label: 'Miękkie zakończenie -ing /ŋ/',
    pattern: /\b[a-z]{3,}ing\b/gi,
    tip: 'Zatrzymaj tył języka na podniebieniu miękkim bez dopowiadania twardego „-k/-g” na końcu wyrazu (np. „meeting”, nie „mitingk”).',
    drill: 'Przeciągnij nosowe zakończenie: "planning_our_meeting_agenda" -> łącz płynnie w kolejną samogłoskę.'
  },
  {
    id: 'final_voicing',
    label: 'Dźwięczność wygłosowa (-d / -v / -z / -g)',
    pattern: /\b(?:need|build|approved|deadline|release|schedule|code|resolve|agree|agreed|manage|update|closed|budget|provide)\b/gi,
    tip: 'Polszczyzna naturalnie ubezdźwięcznia koniec słowa — pilnuj lekkiego wybrzmienia samogłoski przed dźwięczną spółgłoską, aby „need” nie brzmiało jak „neat”, a „code” jak „coat”.',
    drill: 'Pary minimalne (3x na wydechu): "neat — need", "coat — code", "safe — save", "cap — cab".'
  },
  {
    id: 'w_v_contrast',
    label: 'Kontrast /w/ vs /v/',
    pattern: /\b(?:we|will|would|week|work|workflow|verify|value|review|version|deliver|view|overview|validate)\b/gi,
    tip: 'Dla /w/ („we, work”) zaokrąglij mocno wargi jak do „ł”; dla /v/ („verify, value”) oprzyj górne zęby o dolną wargę.',
    drill: 'Naprzemiennie 3 razy: "We will verify every weekly workflow review."'
  }
];

const EXEC_STRESS_GUIDE = Object.freeze({
  strategy: 'STRAT-e-gy (akcent na 1. sylabę, krótkie środkowe „-e-”)',
  priority: 'pri-OR-i-ty (mocne „OR”)',
  architecture: 'AR-chi-tec-ture (mocne „AR”, zredukowane „-i-”)',
  executive: 'eg-ZEC-u-tive (akcent na „ZEC”, nie „ex”)',
  schedule: 'SKED-jool (lub SHED-yool; bez zjadania końcówki)',
  negotiate: 'ne-GO-shi-ate (akcent na „GO”)',
  escalate: 'ES-ca-late (akcent na 1. sylabę)',
  deliverable: 'de-LIV-er-able (akcent na „LIV”)',
  responsibility: 're-spon-si-BIL-i-ty (akcent na „BIL”)',
  dependency: 'de-PEN-den-cy (akcent na „PEN”)',
  analysis: 'a-NAL-y-sis (akcent na „NAL”, nie na końcówkę)',
  budget: 'BUDG-et (krótka samogłoska + miękkie /dʒ/)'
});

/**
 * Local zero-cost English pronunciation & lexical stress profile from transcript + optional DSP metrics.
 */
export function analyzeEnglishPronunciationLocal({
  transcriptText = '',
  userSpeaker = '',
  acousticMetrics = null,
  azureAssessment = null
} = {}) {
  const turns = transcriptText ? extractSimpleTurns(transcriptText) : [];
  const wanted = String(userSpeaker || '').trim().toLowerCase();
  const speakerText = turns.length
    ? turns.filter(t => !wanted || String(t.speaker || '').toLowerCase() === wanted).map(t => t.text).join(' ')
    : String(transcriptText || '');

  if (!speakerText || !/\b(?:the|and|we|with|for|this|is|are|will|to)\b/i.test(speakerText)) {
    return {
      status: 'not_applicable',
      providerUsed: 'local_l1_phonetics',
      focusTargets: [],
      stressWords: [],
      azureScores: null
    };
  }

  const focusTargets = [];
  for (const rule of L1_TARGET_RULES) {
    const matches = speakerText.match(rule.pattern) || [];
    if (!matches.length) continue;
    const sampleWords = [...new Set(matches.map(w => w.toLowerCase()))].slice(0, 6);
    focusTargets.push({
      id: rule.id,
      label: rule.label,
      occurrences: matches.length,
      sampleWords,
      tip: rule.tip,
      drill: rule.drill
    });
  }
  focusTargets.sort((a, b) => b.occurrences - a.occurrences);

  const stressWords = [];
  const lower = speakerText.toLowerCase();
  for (const [word, guide] of Object.entries(EXEC_STRESS_GUIDE)) {
    const re = new RegExp(`\\b${word}\\b`, 'i');
    if (re.test(lower)) {
      stressWords.push({ word, guide });
    }
  }

  let paceHint = null;
  if (acousticMetrics?.syllableRateHz && acousticMetrics.syllableRateHz > 5.4) {
    paceHint = `Wysoka gęstość sylab (${acousticMetrics.syllableRateHz} syl/s) w EN utrudnia wybrzmienie wygłosów — zwolnij o 10% przed kluczowym czasownikiem.`;
  }

  return {
    status: 'evaluated',
    providerUsed: azureAssessment?.ok ? 'azure_plus_local' : 'local_l1_phonetics',
    focusTargets: focusTargets.slice(0, 4),
    stressWords: stressWords.slice(0, 6),
    paceHint,
    azureScores: azureAssessment?.ok ? azureAssessment.scores : null
  };
}

/**
 * Optional Azure Cognitive Services Pronunciation Assessment adapter (strict opt-in).
 * Fails closed to not_configured when speechKey or region are absent.
 */
export async function assessWithAzureSpeech({
  wavPath, wavBytes=null,
  referenceText = '',
  speechKey = process.env.AZURE_SPEECH_KEY || '',
  region = process.env.AZURE_SPEECH_REGION || '',
  language = 'en-US',
  fetchImpl = globalThis.fetch
} = {}) {
  const key = String(speechKey || '').trim();
  const reg = String(region || '').trim();
  if (!key || !reg) {
    return { ok: false, reason: 'azure_speech_not_configured' };
  }
  if (!/^[a-z0-9-]+$/i.test(reg) || !['en-US','pl-PL'].includes(language))return {ok:false,reason:'invalid_speech_settings'};
  if (!wavBytes && (!wavPath || !fs.existsSync(wavPath))) {
    return { ok: false, reason: 'azure_wav_missing' };
  }
  const wavBuf = wavBytes||fs.readFileSync(wavPath);
  if(!Buffer.isBuffer(wavBuf)||wavBuf.length<45||wavBuf.length>960044||wavBuf.readUInt32LE(24)!==16000||
    wavBuf.readUInt16LE(22)!==1||wavBuf.readUInt16LE(34)!==16||!referenceText.trim()||referenceText.length>1000)
    return {ok:false,reason:'invalid_pronunciation_clip'};
  const paParams = {
    ReferenceText: String(referenceText || '').slice(0, 1000),
    GradingSystem: 'HundredMark',
    Granularity: 'Phoneme',
    Dimension: 'Comprehensive',
    EnableMiscue:'True',...(language==='en-US'?{PhonemeAlphabet:'IPA',EnableProsodyAssessment:'True'}:{})
  };
  const headerB64 = Buffer.from(JSON.stringify(paParams), 'utf8').toString('base64');
  const url = `https://${encodeURIComponent(reg)}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1?language=${encodeURIComponent(language)}&format=detailed`;

  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'Ocp-Apim-Subscription-Key': key,
      'Content-Type': 'audio/wav; codecs=audio-pcm; samplerate=16000',
      Accept: 'application/json',
      'Pronunciation-Assessment': headerB64
    },
    body: wavBuf,signal:AbortSignal.timeout(25000),redirect:'error'
  });
  if (!res.ok) {
    return { ok: false, reason: `azure_http_${res.status}`, httpStatus: res.status };
  }
  const data = await res.json();
  const best = Array.isArray(data?.NBest) ? data.NBest[0] : null;
  if(!best||!Array.isArray(best.Words)||!best.Words.length||best.Words.length>120)return {ok:false,reason:'no_word_result'};
  const pa=best.PronunciationAssessment||best;
  const score=x=>Number.isFinite(x)&&x>=0&&x<=100?x:null;
  const stamp=x=>Number.isFinite(x)&&x>=0?Math.round(x/10000):null;
  return {
    ok:true,
    scores:{accuracyScore:score(pa.AccuracyScore),fluencyScore:score(pa.FluencyScore),
      prosodyScore:score(pa.ProsodyScore),pronScore:score(pa.PronScore)},
    words:best.Words.map(w=>{
      const startMs=stamp(w.Offset),length=stamp(w.Duration);
      const phonemes=Array.isArray(w.Phonemes)?w.Phonemes.slice(0,40):[];
      return {word:w.Word,startMs,endMs:startMs!=null&&length>0?startMs+length:null,
        accuracyScore:score(w.PronunciationAssessment?.AccuracyScore??w.AccuracyScore),
        errorType:w.PronunciationAssessment?.ErrorType??w.ErrorType??null,
        phonemes:phonemes.map((p,i)=>({position:i+1,
          symbol:language==='en-US'&&/^[\p{L}\p{M}ːˈˌ]{1,8}$/u.test(p.Phoneme||'')?p.Phoneme:null,
          score:score(p.PronunciationAssessment?.AccuracyScore??p.AccuracyScore)
        })).filter(p=>p.score!=null)};
    })
  };
}
