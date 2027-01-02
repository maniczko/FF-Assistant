import { icon, setIconLabel } from './icons.mjs';

const $ = id => document.getElementById(id);

// Production readiness R2-2: buttons and labels show the app's SVG icons instead of emoji and
// Unicode glyphs. A label written with a leading glyph ("▶ Odtwarzaj") or a trailing check
// ("Krok ✓") is drawn with the matching icon; any other text stays as it is.
const GLYPH_ICONS = { '▶': 'play', '❚❚': 'pause', '⏸': 'pause', '■': 'stop', '●': 'record', '✕': 'close', '✓': 'check', '⚠': 'warning' };
function setLabel(node, text) {
  const value = String(text);
  const lead = /^(❚❚|[▶⏸■●✕✓⚠])\s+([\s\S]*)$/u.exec(value);
  if (lead) return setIconLabel(node, GLYPH_ICONS[lead[1]], lead[2]);
  const trail = /^([\s\S]*\S)\s+✓$/u.exec(value);
  if (trail) {
    node.replaceChildren(document.createTextNode(trail[1] + ' '), icon('check'));
    node.classList.add('has-icon');
    return node;
  }
  node.textContent = value;
  return node;
}
function hydrateIcons(root = document) {
  for (const node of root.querySelectorAll('[data-icon]')) {
    if (!node.querySelector('svg')) node.prepend(icon(node.dataset.icon));
  }
}
hydrateIcons();
const token = location.hash.slice(1) || sessionStorage.getItem('ff-session') || '';
if (token) sessionStorage.setItem('ff-session', token);
const isEmbedded = location.search.includes('embedded=1') || sessionStorage.getItem('ff-embedded') === '1';
if (isEmbedded) {
  sessionStorage.setItem('ff-embedded', '1');
  document.documentElement.setAttribute('data-embedded', '1');
}
if (location.hash || location.search) history.replaceState(null, '', '/coach-ui');

const VIEW_LABELS = {
  dashboard: 'Panel',
  meeting_review: 'Przegląd spotkania',
  voice_coach: 'Głos',
  executive_coach: 'Komunikacja menedżerska',
  english_coach: 'Angielski',
  polish_coach: 'Polszczyzna',
  training_center: 'Centrum treningu',
  progress: 'Postępy',
  audio_library: 'Nagrania i import',
  settings: 'Ustawienia i zgody',
  api_usage: 'Zużycie API i portfel'
};

let currentView = 'dashboard';
let selectedRecordId = '';
let sdSessionConsent = false;
async function changeRecordingConsent(checked){
  sdSessionConsent=checked;
  if(checked)return;
  const profileId=$('profileSelect').value;
  pendingTrainingScenario=null;
  abPracticeByRecord.clear();
  try{
    const out=await coachApi({action:'withdraw_training_consent',profileId});
    if(!out.ok)throw Error();
    showToast('Zgoda wycofana. Zatrzymano trening. Wcześniej zapisane pliki pozostają na dysku.');
    if(profileId===$('profileSelect').value)void loadView(currentView);
  }catch{showToast('Nie potwierdzono zatrzymania. Sprawdź wskaźnik nagrywania i kliknij Stop.');}
}
let sdSessionCloudAi = false;
let voiceBenchmarkMode = 'clevel';
let activeFrameworkFilter = 'ALL';
let activeAudioEl = null;
let audioKeysBound = false;
let lastConsumedHandoffTs = '';
let pendingTrainingScenario = null;
const abPracticeByRecord = new Map();

function applyTheme(theme) {
  const next = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  try { localStorage.setItem('ff-coach-theme', next); } catch {}
  const btn = $('themeToggle');
  if (btn) setIconLabel(btn, next === 'light' ? 'moon' : 'sun', next === 'light' ? 'Ciemny' : 'Jasny');
  return next;
}

function formatClock(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function buildPostMeetingQueueSection(data) {
  const items = Array.isArray(data.postMeetingQueue) ? data.postMeetingQueue : [];
  if (!items.length) return null;
  const list = el('div', '', 'form-stack');
  for (const item of items) {
    const qc = el('div', '', 'ff-queue-card');
    const head = el('div', '', 'ff-queue-head');
    const title = el('strong', item.title || item.id);
    const metaBadges = el('div', '', 'btn-row');
    const audioBadge = el('span', item.hasAudio
      ? `Audio: ${item.matchedAudioName || 'WAV/MP3'}${item.matchedDeltaMs !== null && item.matchedDeltaMs !== undefined ? ` (±${Math.round(Number(item.matchedDeltaMs) / 1000)}s)` : ''}`
      : 'Tylko transkrypcja', `gate-badge ${item.hasAudio ? 'gate-ok' : 'gate-na'}`);
    const estText = item.estimateUsd !== null && item.estimateUsd !== undefined ? `$${Number(item.estimateUsd).toFixed(4)}` : 'szacunek po starcie';
    const costBadge = el('span', `Koszt est.: ${estText}`, 'gate-badge gate-na');
    metaBadges.append(audioBadge, costBadge);
    head.append(title, metaBadges);

    const profSel = el('select');
    for (const [pid, label] of [['onedynamics', 'OneDynamics'], ['alfavox', 'Alfavox'], ['prywatne', 'Prywatne']]) {
      const o = el('option', label);
      o.value = pid;
      if (item.profileId === pid) o.selected = true;
      profSel.append(o);
    }
    const profRow = el('label', item.profileAmbiguous
      ? 'Wykryto niejednoznaczny profil — potwierdź klienta: '
      : 'Rozpoznany profil klienta: ');
    profRow.append(profSel);

    const recChk = el('input'); recChk.type = 'checkbox';
    const aiChk = el('input'); aiChk.type = 'checkbox';
    const l1 = el('label', '', 'form-inline'); l1.append(recChk, el('span', 'Zgoda na przetwarzanie spotkania w wybranym profilu'));
    const l2 = el('label', '', 'form-inline'); l2.append(aiChk, el('span', 'Zgoda na analizę chmurową OpenAI'));

    const btnRow = el('div', '', 'btn-row');
    const runBtn = el('button', 'Analizuj (1-klik)', 'btn-primary');
    const dismissBtn = el('button', 'Odrzuć');
    runBtn.onclick = async () => {
      if (!recChk.checked || !aiChk.checked) {
        showToast('Zaznacz obie zgody (nagranie + OpenAI), aby analizować spotkanie z kolejki.');
        return;
      }
      runBtn.disabled = true;
      showToast(`Analizuję spotkanie „${item.title}”...`);
      try {
        const res = await coachApi({
          action: 'analyze_post_meeting_candidate',
          profileId: profSel.value,
          candidateId: item.id,
          recordingConsent: true,
          cloudAiAuthorized: true
        });
        if (!res.ok) {
          showToast(`Błąd analizy: ${res.reason || 'nieznany'}`);
          runBtn.disabled = false;
          return;
        }
        if (res.recordId) selectedRecordId = res.recordId;
        showToast(`Zanalizowano spotkanie w profilu ${res.analyzedProfileId || profSel.value}.`);
        void loadView('dashboard');
      } catch (err) {
        showToast(`Błąd kolejki: ${err.message}`);
        runBtn.disabled = false;
      }
    };
    dismissBtn.onclick = async () => {
      await coachApi({ action: 'dismiss_post_meeting_candidate', profileId: $('profileSelect').value, candidateId: item.id });
      showToast('Usunięto pozycję z kolejki post-meeting.');
      void loadView(currentView);
    };
    btnRow.append(runBtn, dismissBtn);
    qc.append(head, profRow, l1, l2, btnRow);
    list.append(qc);
  }
  return cardSection(`Wykryte spotkania do analizy (${items.length})`, list);
}

function launchAbTrainingFromReport(spec = {}) {
  pendingTrainingScenario = {
    scenario:spec.scenario||'practice',turnId:spec.turnId||null,hasA:Boolean(spec.hasA),profileId:$("profileSelect").value,
    title: spec.title || 'Ćwiczenie A/B z raportu',
    prompt: spec.prompt || '',
    referenceExcerpt: spec.referenceExcerpt || '',
    passCriteria: spec.passCriteria || 'Czas <= 35 s · tempo 130–155 WPM · min. 2 pauzy >= 600 ms',
    targetDurationSec: Number(spec.targetDurationSec || 35),
    cardId: spec.cardId || null,
    recordId: spec.recordId || selectedRecordId || undefined,
    fromMeetingClip: Boolean(spec.turnId && spec.hasA),
    transcriptB: ''
  };
  void loadView('training_center').then(() => {
    const elBox = document.querySelector('.practice-scenario');
    if (elBox && typeof elBox.scrollIntoView === 'function') {
      elBox.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });
}

const VOICE_PRESETS = {
  clevel: {
    label: 'Prezentacja dla Zarządu (C-level)',
    wpm: [130, 155, 220],
    pauseMs: [400, 900, 2000],
    f0Std: [25, 75, 110],
    dynDb: [30, 55, 70]
  },
  working: {
    label: 'Rozmowa robocza / Daily',
    wpm: [140, 175, 220],
    pauseMs: [250, 750, 2000],
    f0Std: [20, 70, 110],
    dynDb: [25, 55, 70]
  }
};

function buildProsodyCanvas(baseContour, practiceContour = null) {
  const wrap = el('div', '', 'rewrite-card');
  const ptsA = Array.isArray(baseContour?.points) ? baseContour.points : [];
  const ptsB = Array.isArray(practiceContour?.points) ? practiceContour.points : [];
  if (!ptsA.length && !ptsB.length) {
    wrap.append(el('p', 'Brak konturu F0/dB (wymagany tor PCM16).', 'muted-text'));
    return wrap;
  }
  const legend = el('p', ptsB.length
    ? 'Krzywa F0 (Hz) + energia (dB): fioletowa = Baza (przed) · zielona = Próba B (po ćwiczeniu)'
    : 'Krzywa F0 (Hz, fioletowa) na tle energii głosu (dB, obszar)', 'muted-text');
  const canvas = document.createElement('canvas');
  canvas.width = 760;
  canvas.height = 180;
  canvas.style.width = '100%';
  canvas.style.height = '180px';
  canvas.style.display = 'block';
  canvas.style.borderRadius = '8px';
  canvas.style.background = '#131420';
  canvas.setAttribute('aria-label', 'Wykres konturu intonacji F0 i głośności dB');

  const ctx = canvas.getContext('2d');
  if (ctx) {
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(198,169,255,0.12)';
    ctx.lineWidth = 1;
    for (let g = 1; g < 4; g += 1) {
      const y = Math.round((h / 4) * g);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    const drawEnergy = (pts, fillStyle) => {
      if (pts.length < 2) return;
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (let i = 0; i < pts.length; i += 1) {
        const x = (i / Math.max(1, pts.length - 1)) * w;
        const dbClamped = Math.max(-75, Math.min(-5, Number(pts[i].db ?? -75)));
        const y = h - ((dbClamped + 75) / 70) * (h * 0.45);
        ctx.lineTo(x, y);
      }
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fillStyle = fillStyle;
      ctx.fill();
    };

    const drawPitch = (pts, strokeStyle) => {
      if (pts.length < 2) return;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < pts.length; i += 1) {
        const f0 = pts[i].f0;
        if (!f0 || f0 < 65 || f0 > 380) {
          started = false;
          continue;
        }
        const x = (i / Math.max(1, pts.length - 1)) * w;
        const y = h - ((f0 - 65) / 315) * (h - 24) - 12;
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = 2.2;
      ctx.stroke();
    };

    drawEnergy(ptsA, 'rgba(198, 169, 255, 0.14)');
    drawPitch(ptsA, '#c6a9ff');
    if (ptsB.length) {
      drawEnergy(ptsB, 'rgba(74, 222, 128, 0.14)');
      drawPitch(ptsB, '#4ade80');
    }
  }
  wrap.append(legend, canvas);
  return wrap;
}

function fmtMs(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(Number(ms))) return '';
  const totalSec = Math.max(0, Math.round(Number(ms) / 1000));
  const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
  const ss = String(totalSec % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function parseTimestampSecFromText(text) {
  const m = /(\d{2}):(\d{2})/.exec(String(text || ''));
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

// Compact player for short drill / reading takes, styled like the main player (no native grey <audio controls>).
function takePlayer(src, label) {
  const audio = document.createElement('audio');
  audio.preload = 'none';
  audio.src = src;
  const wrap = el('span', '', 'ff-player-controls');
  const btn = el('button', `▶ ${label}`, 'ff-player-play');
  const time = el('span', '0:00', 'ff-player-time');
  btn.onclick = () => {
    if (audio.paused) void audio.play().catch(() => showToast('Nie można odtworzyć nagrania.'));
    else audio.pause();
  };
  audio.onplay = () => { setLabel(btn, `❚❚ ${label}`); };
  audio.onpause = () => { setLabel(btn, `▶ ${label}`); };
  audio.onended = audio.onpause;
  audio.ontimeupdate = () => {
    const s = Math.floor(audio.currentTime || 0);
    time.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  wrap.append(btn, time, audio);
  return wrap;
}

function buildAudioPlayerBar(data, body) {
  activeAudioEl = null;
  if (!data.localAudioAvailable || !data.latestReport) return;
  const wrap = el('div', '', 'ff-audio-player');
  wrap.setAttribute('data-player-title', data.latestRecordMeta?.title || data.latestReport.meetingId || '');

  const audio = document.createElement('audio');
  audio.controls = false;
  audio.hidden = true;
  audio.preload = 'metadata';
  const params = new URLSearchParams({
    t: token,
    meetingId: data.latestReport.meetingId || '',
    title: data.latestRecordMeta?.title || ''
  });
  audio.src = `/coach-audio?${params.toString()}`;
  activeAudioEl = audio;

  const head = el('div', '', 'ff-player-head');
  const lbl = el('span', `Odtwarzacz Coach · ${data.latestRecordMeta?.title || data.latestReport.meetingId}`, 'ff-player-title');
  const timeLbl = el('span', '00:00 / --:--', 'ff-player-time');
  head.append(lbl, timeLbl);

  const controls = el('div', '', 'ff-player-controls');
  const playBtn = el('button', '▶ Odtwarzaj', 'ff-player-play');
  playBtn.type = 'button';

  const track = el('div', '', 'ff-player-track');
  const range = document.createElement('input');
  range.type = 'range';
  range.min = '0';
  range.max = '100';
  range.step = '0.1';
  range.value = '0';
  range.className = 'ff-player-range';
  range.setAttribute('aria-label', 'Pozycja nagrania audio');

  const markersRow = el('div', '', 'ff-player-markers');
  const markerMap = new Map();
  for (const rw of (data.latestReport.executiveCoach?.rewrites || [])) {
    if (rw?.timestampMs === undefined || rw?.timestampMs === null) continue;
    const sec = Math.max(0, Math.round(Number(rw.timestampMs) / 1000));
    if (!markerMap.has(sec)) markerMap.set(sec, rw.framework ? `[${rw.framework}]` : 'Korekta');
  }
  for (const eng of (data.latestReport.englishCoach?.items || [])) {
    if (eng?.timestampMs === undefined || eng?.timestampMs === null) continue;
    const sec = Math.max(0, Math.round(Number(eng.timestampMs) / 1000));
    if (!markerMap.has(sec)) markerMap.set(sec, 'EN');
  }
  const pinButtons = [];
  for (const [sec, tag] of Array.from(markerMap.entries()).sort((a, b) => a[0] - b[0]).slice(0, 8)) {
    const pin = el('button', `${formatClock(sec)} ${tag}`, 'ff-player-pin');
    pin.type = 'button';
    pin.dataset.sec = String(sec);
    pin.title = `Skocz do ${formatClock(sec)} (${tag})`;
    pin.onclick = () => {
      playAtSeconds(sec);
      for (const p of pinButtons) p.classList.toggle('active', p === pin);
    };
    pinButtons.push(pin);
    markersRow.append(pin);
  }
  track.append(range);
  if (pinButtons.length) track.append(markersRow);

  const speeds = el('div', '', 'ff-player-speeds');
  const speedBtns = [];
  for (const rate of [0.75, 1.0, 1.25]) {
    const sb = el('button', `${rate}x`, rate === 1.0 ? 'ff-speed-btn active' : 'ff-speed-btn');
    sb.type = 'button';
    sb.onclick = () => {
      audio.playbackRate = rate;
      for (const b of speedBtns) b.classList.toggle('active', b === sb);
    };
    speedBtns.push(sb);
    speeds.append(sb);
  }

  const syncTimeUi = () => {
    const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
    const cur = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
    timeLbl.textContent = `${formatClock(cur)} / ${dur > 0 ? formatClock(dur) : '--:--'}`;
    if (dur > 0) {
      range.max = String(dur);
      range.value = String(cur);
    }
    setLabel(playBtn, audio.paused ? '▶ Odtwarzaj' : '⏸ Pauza');
  };
  playBtn.onclick = () => {
    if (audio.paused) void audio.play().catch(() => {});
    else audio.pause();
    syncTimeUi();
  };
  range.oninput = () => {
    audio.currentTime = Number(range.value) || 0;
    syncTimeUi();
  };
  audio.addEventListener('loadedmetadata', syncTimeUi);
  audio.addEventListener('timeupdate', syncTimeUi);
  audio.addEventListener('play', syncTimeUi);
  audio.addEventListener('pause', syncTimeUi);
  audio.addEventListener('ended', syncTimeUi);

  if (!audioKeysBound) {
    audioKeysBound = true;
    document.addEventListener('keydown', evt => {
      if (!activeAudioEl || !activeAudioEl.isConnected) return;
      const tag = evt.target && evt.target.tagName ? evt.target.tagName.toUpperCase() : '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') return;
      if (evt.code === 'Space') {
        evt.preventDefault();
        if (activeAudioEl.paused) void activeAudioEl.play().catch(() => {});
        else activeAudioEl.pause();
      } else if (evt.code === 'ArrowLeft') {
        evt.preventDefault();
        activeAudioEl.currentTime = Math.max(0, (activeAudioEl.currentTime || 0) - 5);
      } else if (evt.code === 'ArrowRight') {
        evt.preventDefault();
        const maxT = Number.isFinite(activeAudioEl.duration) ? activeAudioEl.duration : (activeAudioEl.currentTime || 0) + 5;
        activeAudioEl.currentTime = Math.min(maxT, (activeAudioEl.currentTime || 0) + 5);
      }
    });
  }

  controls.append(playBtn, track, speeds);
  wrap.append(head, controls, audio);
  body.append(wrap);
}

function playAtSeconds(sec, clipDurationSec = 15) {
  clipCleanup?.();
  if (!activeAudioEl) {
    showToast('Lokalny plik MP3/WAV dla tego spotkania nie jest dostępny na dysku.');
    return;
  }
  const audio = activeAudioEl;
  const target = Math.max(0, Number(sec) || 0);
  const stopAt = Number.isFinite(Number(clipDurationSec)) && Number(clipDurationSec) > 0 ? target + Number(clipDurationSec) : null;
  let rafId = 0;
  const clear = () => {
    cancelAnimationFrame(rafId);
    audio.removeEventListener('pause', clear);
    if (clipCleanup === clear) clipCleanup = null;
  };
  const tick = () => {
    if (audio !== activeAudioEl || !audio.isConnected) { clear(); return; }
    if (stopAt !== null && audio.currentTime >= stopAt) { audio.pause(); clear(); return; }
    rafId = requestAnimationFrame(tick);
  };
  const seekAndPlay = () => {
    audio.currentTime = target;
    clipCleanup = clear;
    audio.addEventListener('pause', clear, { once: true });
    void audio.play().then(() => { if (clipCleanup === clear) tick(); }).catch(() => { clear(); });
  };
  if (audio.readyState >= 1) seekAndPlay();
  else audio.addEventListener('loadedmetadata', seekAndPlay, { once: true });
}

async function addRewriteToSm2({ category = 'client_simulation', prompt, referenceAnswer, reportId }) {
  try {
    const res = await coachApi({
      action: 'add_training_card',
      profileId: $('profileSelect').value,
      category,
      prompt,
      referenceAnswer,
      sourceReportId: reportId || null
    });
    showToast(res.added ? 'Dodano kartę do talii powtórek (Trening).' : 'Ta karta jest już w Twojej talii powtórek.');
  } catch (err) {
    showToast(`Błąd zapisu karty: ${formatCoachError(err.message)}`);
  }
}

function formatCoachError(raw) {
  const code = String(raw || '').trim();
  const map = {
    meeting_budget_exceeded:'Przekroczono limit kosztu spotkania. Sprawdź koszt dla Batch lub krótszego nagrania.',
    audio_required:'Brak ścieżki audio. Wybierz spotkanie z nagraniem.',
    audio_decode_required:'Nie udało się podzielić ścieżki. Wczytaj WAV PCM 16-bit.',
    audio_duration_unknown:'Nie można ustalić długości nagrania.',
    invalid_word_timing:'Sprawdź format JSON i kolejność czasów słów.',
    no_matching_word_timing:'Czasy słów nie pasują do żadnej pełnej wypowiedzi wybranego mówcy.',
    pair_expired:'Próby wygasły lub nagranie zmieniło się. Nagraj nową parę.',
    pair_unconfirmed:'Model nie potwierdził porównywalności lub zabrakło przykładów z obu prób.',
    practice_signal:'Zbyt słaba jakość jednej z prób. Nagraj ją ponownie.',
    analysis_in_progress:'Takie nagranie już czeka na wynik.',
    batch_incomplete_audio_batch:'Brakuje części odpowiedzi z kolejki. Nie zapisano niepełnego raportu.',
    ai_request_timeout: 'Przekroczono limit czasu odpowiedzi AI (długie nagranie lub duży transkrypt). Spróbuj trybu „Tylko tekst” lub ponów analizę.',
    gdrive_auth_required: 'Brak autoryzacji Google Drive OAuth do pobrania MP3. Połącz Google Drive w Settings albo użyj trybu „Tylko tekst”.',
    gdrive_unauthorized: 'Sesja Google Drive wygasła — połącz Google Drive ponownie w zakładce Settings.',
    gdrive_rate_limited: 'Google Drive chwilowo ograniczył zapytania — spróbuj za chwilę.',
    audio_processing_failed: 'Nie udało się przekonwertować pliku audio (WMF/WAV). Sprawdź plik lub użyj trybu „Tylko tekst”.',
    speaker_specific_audio_required: 'Nagranie zawiera kilka osób. Przed analizą wybierz i wyodrębnij głos właściwego mówcy albo użyj trybu „Tylko tekst”.',
    speaker_selection_required: 'Wybierz swoją etykietę mówcy w bibliotece nagrań przed uruchomieniem raportu.',
    speaker_selection_invalid: 'Wybranej etykiety mówcy nie znaleziono w transkrypcji. Odśwież listę i wybierz ponownie.',
    speaker_overlap_requires_manual_review: 'Wypowiedzi mówców nakładają się. Wybierz inny fragment lub użyj trybu „Tylko tekst”.',
    fireflies_key_missing: 'Brak klucza API Fireflies Pro — uzupełnij go w głównym oknie FF Assistant.',
    fireflies_transcript_not_found: 'Nie znaleziono wybranej transkrypcji w Fireflies Pro.',
    openai_api_key_required: 'Brak klucza OpenAI API — skonfiguruj go w FF Assistant.',
    openai_key_required: 'Brak klucza OpenAI API — skonfiguruj go w FF Assistant.',
    insufficient_quota: 'Wyczerpano limit środków na koncie OpenAI (429 insufficient_quota).',
    ai_quota_exhausted: 'Na koncie OpenAI skończyły się środki — uzupełnij płatności albo korzystaj z pomiarów lokalnych ($0.00).',
    openai_quota_exhausted: 'Na koncie OpenAI skończyły się środki — uzupełnij płatności albo korzystaj z pomiarów lokalnych ($0.00).',
    ai_rate_limited: 'OpenAI chwilowo ograniczyło liczbę zapytań (429). Odczekaj chwilę i ponów.',
    openai_rate_limited: 'OpenAI chwilowo ograniczyło liczbę zapytań (429). Odczekaj chwilę i ponów.',
    ai_unauthorized: 'OpenAI odrzuciło klucz API (401/403). Sprawdź klucz i uprawnienia projektu.',
    openai_unauthorized: 'OpenAI odrzuciło klucz API (401/403). Sprawdź klucz i uprawnienia projektu.',
    ai_timeout: 'Przekroczono limit czasu odpowiedzi OpenAI. Ponów próbę lub wybierz tryb lokalny.',
    ai_unavailable: 'Usługa AI jest chwilowo niedostępna. Pomiary lokalne ($0.00) działają bez przeszkód.',
    pricing_unavailable: 'Cennik modeli wygasł lub jest niedostępny — zaktualizuj konfigurację budżetu w Settings.',
    paused_live_reserve: 'Analiza wstrzymana, aby zachować rezerwę budżetową dla trybu Live.',
    blocked_speaker_isolation: 'Analiza audio wstrzymana: wymagane wyodrębnienie ścieżki wybranego mówcy.',
    notion_rate_limited: 'Notion ograniczyło liczbę zapytań (429). Odczekaj chwilę i spróbuj ponownie.',
    notion_timeout: 'Notion nie odpowiedział w limicie czasu. Spróbuj ponownie.',
    notion_unavailable: 'Usługa Notion jest chwilowo niedostępna.',
    notion_unauthorized: 'Notion odrzuciło token dostępu (401/403). Sprawdź token i uprawnienia.',
    invalid_reference_audio: 'Plik wzorca musi być poprawnym nagraniem WAV (PCM, maks. 10 MB).',
    score_takes_incomplete: 'Do porównania A/B potrzebne są dwa zapisane nagrania (np. Wzorzec i Po lub Przed i Po).',
    orchestrator_not_attached: 'Moduł analizy Coach nie jest podpięty (sprawdź konfigurację budżetu w Settings).',
    calendar_failed: 'Analiza nie powiodła się po stronie serwera lokalnego — sprawdź logi lub połączenie internetowe.'
  };
  if (map[code]) return `${map[code]} [${code}]`;
  if (/^openai_http_(\d+)/i.test(code)) return `Błąd odpowiedzi OpenAI (${code}) — sprawdź limit lub dostępność modelu.`;
  if (/^openai_batch_http_(\d+)/i.test(code)) return `Błąd kolejki Batch OpenAI (${code}).`;
  return code || 'Nieznany błąd analizy.';
}

async function coachApi(payload) {
  const res = await fetch('/coach', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-FF-Calendar': token
    },
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  if (!res.ok) throw Error(data?.error || 'coach_request_failed');
  return data;
}

function el(tag, text = '', cls = '') {
  const node = document.createElement(tag);
  if (text instanceof Node) {
    node.append(text);
  } else if (text !== '' && text !== null && text !== undefined) {
    setLabel(node, text);
  }
  if (cls) node.className = cls;
  return node;
}

function cardSection(title, ...children) {
  const box = el('section', '', 'section-card');
  box.append(el('h2', title, 'section-title'), ...children);
  return box;
}

function bulletList(items, emptyText) {
  if (!items || !items.length) return el('p', emptyText, 'muted-text');
  const ul = el('ul', '', 'clean-list');
  for (const item of items) ul.append(el('li', String(item)));
  return ul;
}

function showToast(msg) {
  const t = $('coachToast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => { t.hidden = true; }, 4200);
}

function renderWallet(wallet) {
  if (!wallet) return;
  $('walletBalance').textContent = `$${Number(wallet.availableForCoachUsd ?? 0).toFixed(2)}`;
  const pausedTxt = wallet.pausedReason ? ` · PAUZA: ${wallet.pausedReason}` : '';
  $('walletReserve').textContent = `Rezerwa asystenta na żywo: $${Number(wallet.hardFloorReserveUsd ?? 2.5).toFixed(2)} · Łącznie: $${Number(wallet.availableTotalUsd ?? 0).toFixed(2)}${pausedTxt}`;
  if (wallet.pricingDaysLeft <= 14 && wallet.pricingUntil) {
    const when = wallet.pricingDaysLeft < 0 ? 'wygasł' : wallet.pricingDaysLeft === 0 ? 'wygasa dziś' : 'wygasa za '+wallet.pricingDaysLeft+' dni';
    $('walletReserve').textContent += ' · Cennik '+when+' ('+wallet.pricingUntil+' UTC). Sprawdź stawki przed kolejną analizą.';
  }
}

function buildReportPicker(data, body) {
  if (!data.reportsIndex?.length) return;
  const bar = el('div', '', 'report-bar');
  bar.append(el('span', 'Wybrany raport:', 'muted-text'));
  const sel = el('select');
  sel.setAttribute('aria-label', 'Wybierz raport spotkania');
  for (const item of data.reportsIndex) {
    const opt = el('option', `${item.title || item.meetingId} (${String(item.generatedAtUtc || '').slice(0, 10)}) — ${item.executiveScore ?? '?'}/5`);
    opt.value = item.recordId;
    if (item.recordId === data.activeRecordId) opt.selected = true;
    sel.append(opt);
  }
  sel.onchange = () => {
    selectedRecordId = sel.value;
    void loadView(currentView);
  };
  const activeItem = data.reportsIndex.find(r => r.recordId === data.activeRecordId) || data.reportsIndex[0];
  if (activeItem?.analysisMode) {
    const modeLabel = activeItem.analysisMode === 'audio_plus_transcript' ? 'Audio + Transkrypcja' : activeItem.analysisMode;
    bar.append(el('span', modeLabel, 'badge-isolated'));
  }
  bar.append(sel);
  body.append(bar);
}

function scoreColorClass(score) {
  const n = Number(score);
  if (!Number.isFinite(n)) return '';
  if (n >= 4) return 'score-good';
  if (n >= 3) return 'score-mid';
  return 'score-low';
}

function parseDim(raw) {
  if (raw === null || raw === undefined) return { score: null, evidenceQuote: '', assessment: '' };
  if (typeof raw === 'object') {
    const s = Number(raw.score);
    return {
      score: Number.isFinite(s) ? s : null,
      evidenceQuote: raw.evidenceQuote ? String(raw.evidenceQuote) : '',
      assessment: raw.assessment ? String(raw.assessment) : ''
    };
  }
  const n = Number(raw);
  return { score: Number.isFinite(n) ? n : null, evidenceQuote: '', assessment: '' };
}

function renderSimulationBanner(rep, body) {
  if (!rep?.isSimulation) return;
  body.append(el('div', 'Tryb podglądu offline (bez płatnego AI OpenAI): oceny komunikacji mają charakter poglądowy, a pomiary głosu pochodzą wyłącznie z lokalnego pliku audio.', 'diag-box'));
}

let clipCleanup=null;
function playLessonClip(moment,phrase,highlightMs=moment.startMs) {
  const audio=activeAudioEl;
  if(!audio) return;
  clipCleanup?.();
  const start=moment.startMs/1000;
  let frame=0;
  function clear(){
    cancelAnimationFrame(frame);
    audio.removeEventListener('loadedmetadata',begin);
    audio.removeEventListener('pause',clear);
    phrase.classList.remove('hearing');
    for(const word of phrase.querySelectorAll('[data-word-start]'))word.classList.remove('hearing');
    clipCleanup=null;
  }
  function update(){
    if(audio!==activeAudioEl || !audio.isConnected || audio.currentTime>=start+15 || audio.currentTime<start-0.1) {
      audio.pause(); clear(); return;
    }
    const words=phrase.querySelectorAll('[data-word-start]');
    for(const word of words)word.classList.toggle('hearing',audio.currentTime*1000>=Number(word.dataset.wordStart)&&audio.currentTime*1000<Number(word.dataset.wordEnd));
    phrase.classList.toggle('hearing',!words.length && audio.currentTime>=highlightMs/1000 && audio.currentTime<moment.endMs/1000);
    frame=requestAnimationFrame(update);
  }
  function begin(){
    if(start>=audio.duration) {clear();showToast('Ten fragment wykracza poza lokalny plik.');return;}
    audio.currentTime=start;
    audio.addEventListener('pause',clear);
    audio.play().then(()=>{if(clipCleanup===clear)update();}).catch(()=>{clear();showToast('Nie można odtworzyć fragmentu.');});
  }
  clipCleanup=clear;
  if(audio.readyState>=1) begin(); else audio.addEventListener('loadedmetadata',begin,{once:true});
}
function speechLine(text){
  const line=el('div','','spoken-line');
  for(const [i,t] of String(text||'').split('**').entries()) {
    if(i%2) line.append(el('strong',t));
    else for(const piece of t.split(/(\|)/)) line.append(piece==='|'?el('span',' | ','pause-cue'):document.createTextNode(piece));
  }
  return line;
}
function renderLesson(rep,data,body){
  const lesson=rep.lesson;
  const moments=lesson?.moments||[];
  if(!moments.length) {
    body.append(el('p','Brak zweryfikowanego fragmentu. Poniżej dostępne informacje i ćwiczenia.','diag-box'));
    return false;
  }
  const panel=el('section','','lesson-panel');
  panel.setAttribute('aria-label','Lekcja z nagrania');
  const controls=el('div','','btn-row');
  const focus=el('div','','lesson-focus');
  focus.setAttribute('aria-live','polite');
  function choose(m) {
    clipCleanup?.();
    activeAudioEl?.pause();
    focus.replaceChildren();
    for(const btn of controls.children)btn.setAttribute('aria-pressed',String(btn.dataset.id===m.turnId));
    const rw=rep.executiveCoach.rewrites.find(x=>x.turnId===m.turnId);
    if(!rw) return;
    const time=fmtMs(m.startMs)||'00:00';
    const rootMechanism=lesson.primaryMechanism||rep.crossCorrelation?.primaryMechanism||lesson.mechanism||rep.executiveCoach?.dominantHabit?.name||null;
    const title=rw.weaknessReason||rw.rationale||rootMechanism||'Sprawdź, kiedy pada główna myśl.';
    focus.append(el('div','1 główny mechanizm · '+time,'wallet-title'),el('h2',title));
    if(rootMechanism && rootMechanism!==title){
      focus.append(el('div','Mechanizm źródłowy: '+rootMechanism,'lesson-mechanism-badge'));
    }
    if(lesson.strengthToKeep){
      focus.append(el('p','Zachowaj (głos) · '+lesson.strengthToKeep.text+' ['+fmtMs(lesson.strengthToKeep.timestampMs)+']','lesson-keep'));
    } else if(lesson.contentStrengthToKeep){
      const cs=lesson.contentStrengthToKeep;
      focus.append(el('p','Zachowaj (treść) · '+cs.text+(cs.timestampMs!=null?' ['+fmtMs(cs.timestampMs)+']':''),'lesson-keep'));
    }
    // Visual partytura / acoustic cue strip for the selected moment
    const cues=[];
    if(m.context) cues.push({label:'Po obiekcji rozmówcy',cls:'warn'});
    if(m.metrics?.paceWpm && m.metrics.paceWpm>170) cues.push({label:`Przyspieszenie (${m.metrics.paceWpm} WPM)`,cls:'warn'});
    if(m.metrics?.pauseCount600ms===0) cues.push({label:'Brak pauzy ≥ 600 ms',cls:'warn'});
    if((m.metrics?.fadePct??0)>=40) cues.push({label:`Cichnąca końcówka (${m.metrics.fadePct}%)`,cls:'warn'});
    if(m.metrics?.blufLatencySec!=null && m.metrics.blufLatencySec>=6) cues.push({label:`BLUF po ${m.metrics.blufLatencySec} s`,cls:'warn'});
    if(m.voice?.length) cues.push({label:`Audio: ${m.voice.length} uwag(i)`,cls:'ok'});
    const ccItem=(rep.crossCorrelation?.items||[]).find(x=>x.turnId===m.turnId);
    if(ccItem) cues.push({label:'Korelacja CO×JAK',cls:'accent'});
    if(cues.length){
      const strip=el('div','','lesson-cues-strip');
      for(const c of cues) strip.append(el('span',c.label,`lesson-cue-pill ${c.cls}`));
      focus.append(strip);
    }
    if(m.context) focus.append(el('p','Przed odpowiedzią · '+m.context.text,'muted-text'));
    const columns=el('div','','lesson-columns'), left=el('div'),right=el('div');
    const original=el('p',rw.originalUtterance,'lesson-original');
    if(m.wordTimes?.length){
      original.replaceChildren();
      for(const token of m.wordTimes){
        const word=el('span',token.text);
        word.dataset.wordStart=String(token.startMs);word.dataset.wordEnd=String(token.endMs);
        original.append(word,document.createTextNode(' '));
      }
    }
    left.append(el('div',m.wordTimes?.length?'Z transkrypcji · czasy słów':'Z transkrypcji · cała fraza','wallet-title'),original);
    right.append(el('div','Do powiedzenia · | pauza, pogrubienie oznacza akcent','wallet-title'),
      speechLine(rw.delivery?.improvedExecutiveVersion||rw.improvedExecutiveVersion));
    columns.append(left,right); focus.append(columns);
    if(m.reaction) focus.append(el('p','Następna wypowiedź ['+fmtMs(m.reaction.timestampMs)+'] · '+m.reaction.text,'muted-text'));
    const actions=el('div','','btn-row');
    const play=el('button',data.localAudioAvailable?'Odsłuchaj 15 s':'Brak lokalnego audio','btn-accent');
    play.disabled=!data.localAudioAvailable;
    const diag=m.wordDiagnostics;
    if(diag){
      const source=timingLabel(diag.source);
      left.append(el('p',source+' · '+diag.count+' słów'+(diag.gapBeforeNumberMs!=null?
        ' · '+(diag.quietGap?'Cisza':'Odstęp znaczników')+' przed „'+diag.number+'” · '+diag.gapBeforeNumberMs+' ms':''),'muted-text'));
    }
    play.onclick=()=>playLessonClip({...m,startMs:m.wordTimes?.[0]?.startMs??m.startMs},original);
    const practice=el('button','Przećwicz teraz','btn-primary');
    practice.onclick=()=>launchAbTrainingFromReport({...rep.postMeetingSummary?.drillSpec,
      title:'Próba z '+time,prompt:rw.originalUtterance,recordId:data.activeRecordId,turnId:m.turnId,hasA:Boolean(m.metrics),
      referenceExcerpt:rw.delivery?.improvedExecutiveVersion||rw.improvedExecutiveVersion});
    actions.append(play,practice);
    focus.append(actions);
    const variants=el('details','','lesson-detail');
    variants.append(el('summary','Warianty odpowiedzi · zarząd, spotkanie, prezentacja'));
    const expanded=el('div','','form-stack');
    for(const [label,body] of [['30 s · Zarząd',rw.improvedExecutiveVersion],['3 min · Spotkanie',rw.collaborativeVersion],['10 min · Prezentacja',rw.directiveVersion]]){
      const section=el('div');section.append(el('strong',label),speechLine(body||rw.improvedExecutiveVersion));
      if(!label.startsWith('30')){
        for(const q of rw.supportQuotes||[])section.append(el('p',q,'quote-box'));
        section.append(el('p',label.startsWith('3')?'Wyjaśnij skutek dla rozmówcy i poproś o decyzję.':'Przedstaw kontekst, ryzyko, rekomendację i maksymalnie trzy argumenty. Zakończ pytaniem o decyzję.','muted-text'));
      }
      expanded.append(section);
    }
    variants.append(expanded);focus.append(variants);
    const tips=el('div','','lesson-tips');
    const priorities=m===moments[0]?lesson.priorities:[{area:'structure',text:rw.rationale},{area:'voice',text:m.voice?.[0]?.text}];
    for(const p of priorities.filter(x=>x.text).slice(0,3)){
      const tip=el('div');
      tip.append(el('strong',({structure:'Struktura',voice:'Głos',language:'Język'})[p.area]),el('div',p.text));
      tips.append(tip);
    }
    focus.append(tips);
    const values=[];
    if(m.metrics?.paceWpm) values.push('Tempo tej wypowiedzi ≈ '+m.metrics.paceWpm+' słów/min');
    if(m.metrics?.paceDelta!=null) values.push('Różnica względem własnego tempa '+m.metrics.paceDelta+' słów/min');
    if(m.metrics?.pitchDeltaHz!=null) values.push('Różnica F0 względem własnej bazy '+m.metrics.pitchDeltaHz+' Hz');
    if(m.metrics?.blufLatencySec!=null)values.push('Do rekomendacji '+m.metrics.blufLatencySec+' s');
    if(m.metrics?.pauseCount600ms!=null)values.push('Pauzy ≥600 ms · '+m.metrics.pauseCount600ms);
    if(m.metrics?.fadePct!=null)values.push('Cichnące końcówki · '+m.metrics.fadePct+'%');
    if(values.length){
      const details=el('details','','lesson-detail');
      details.append(el('summary','Pomiary tej odpowiedzi'),el('p',values.join(' · '),'muted-text'));
      focus.append(details);
    }
    if(rep.evidence?.notes && rep.evidence?.rewrites){
      const fraction=x=>x.total?x.anchored+'/'+x.total+' ('+(100*x.anchored/x.total).toFixed(1)+'%)':'brak przykładów';
      focus.append(el('p','Potwierdzony czas i mówca · uwagi '+fraction(rep.evidence.notes)+' · przeredagowania '+fraction(rep.evidence.rewrites),'muted-text'));
    }
    if(rep.voiceCoach?.audioQualityBlocked) focus.append(el('p',rep.voiceCoach.subjectiveObservations.timbreSummary,'diag-box'));
    if(rep.quality?.goNoGo!=='GO') focus.append(el('p','Ocena niepełna. Zweryfikuj wniosek w źródle.','muted-text'));
  }
  for(const m of moments.slice(0,3)){
    const b=el('button',fmtMs(m.startMs)||'00:00','mini-btn');
    b.dataset.id=m.turnId; b.onclick=()=>choose(m); controls.append(b);
  }
  panel.append(controls,focus);
  choose(moments[0]);
  const bl=rep.memory?.baseline;
  if(bl){
    const parts=[];
    if(bl.paceDelta!=null) parts.push(`Tempo ${bl.paceDelta>0?'+':''}${bl.paceDelta} WPM`);
    if(bl.pitchDeltaHz!=null) parts.push(`Ton F0 ${bl.pitchDeltaHz>0?'+':''}${bl.pitchDeltaHz} Hz`);
    if(bl.endingFadeDeltaPct!=null) parts.push(`Cichnące końcówki ${bl.endingFadeDeltaPct>0?'+':''}${bl.endingFadeDeltaPct} pp`);
    if(bl.pauseDeltaMs!=null) parts.push(`Pauzy ${bl.pauseDeltaMs>0?'+':''}${bl.pauseDeltaMs} ms`);
    if(parts.length){
      panel.append(el('div',`Porównanie do Twojej Mapy głosu (${String(bl.date||'').slice(0,10)}): ${parts.join(' · ')}`,'lesson-baseline-strip'));
    }
  }
  for(const t of rep.memory?.trends||[]) if(t.n) {
    const label=({hedging:'Zmiękczenia na 100 słów',endings:'Zanikające końcówki (%)',bluf:'Czas do tezy (s)'})[t.id];
    panel.append(el('p',label+' · mediana z '+t.n+' spotkań '+t.before+' → '+t.now+' ('+(t.delta>0?'+':'')+t.delta+')','muted-text'));
  }
  body.append(panel);
  return true;
}

function renderTakeResult(container,res){
  const match=res.matched;
  if(!match) return;
  container.append(el('p',match.reason,match.status==='comparable'?'tip-box':'diag-box'));
  const table=el('table','','data-table'),head=el('tr');
  for(const k of ['Miara','A','B','Zmiana']) head.append(el('th',k));
  table.append(head);
  const names={paceWpm:'Słowa/min',syllableRateHz:'Sylaby/s',pauseCount600ms:'Pauzy ≥600 ms',fadePct:'Cichnące końcówki (%)',onset:'Początek frazy',hnrDb:'HNR (dB)',blufLatencySec:'Czas do tezy (s)',hedgingPer100Words:'Zmiękczenia na 100 słów'};
  for(const x of match.rows){
    const tr=el('tr');
    for(const value of [names[x.key],x.a,x.b,x.delta]) tr.append(el('td',value==null?'—':String(value)));
    table.append(tr);
  }
  container.append(table,el('p','— oznacza brak pomiaru lub nieporównywalne próby. Bez tekstu B brak WPM, bez wyrównania słów brak czasu do tezy.','muted-text'));
}

function renderDashboard(data, body) {
  const queueCard = buildPostMeetingQueueSection(data);
  if (queueCard) body.append(queueCard);
  const rep = data.latestReport;
  if (!rep) {
    const kpis = el('div', '', 'kpi-grid');
    for (const [label, val] of [
      ['Raporty w profilu', String(data.reportCount ?? 0)],
      ['Do powtórek', `${data.duePlan?.dueTotalCount ?? 0} (${data.duePlan?.selectedMinutes ?? 0} min)`]
    ]) {
      const c = el('div', '', 'kpi-card');
      c.append(el('div', label, 'wallet-title'), el('div', String(val), 'kpi-value'));
      kpis.append(c);
    }
    body.append(kpis);
    const goRec = el('button', 'Przejdź do Nagrań →', 'btn-accent');
    goRec.onclick = () => void loadView('audio_library');
    body.append(cardSection('Brak raportów w profilu',
      el('p', 'Przejdź do zakładki „Nagrania”, aby przeanalizować wybrane nagranie lub transkrypcję.', 'muted-text'),
      goRec
    ));
    return;
  }

  renderSimulationBanner(rep, body);
  buildAudioPlayerBar(data, body);

  const detailed=renderLesson(rep,data,body);
  renderFocusPlan(rep,data,body);
  if(detailed){
    const lower=el('details','','lesson-detail');
    lower.append(el('summary','Wszystkie wskaźniki i ćwiczenia'));
    body.append(lower);
    body=lower;
  }
  const curExec = rep.executiveCoach?.overallScore;
  const prevExec = data.previousReportMeta?.executiveScore !== null && data.previousReportMeta?.executiveScore !== undefined
    ? Number(data.previousReportMeta.executiveScore)
    : null;
  const delta = Number.isFinite(curExec) && Number.isFinite(prevExec) ? Number((curExec - prevExec).toFixed(2)) : null;

  const dims = rep.executiveCoach?.dimensions || {};
  const dimLabels = {
    clarity: 'Klarowność',
    conciseness: 'Zwięzłość',
    executivePresence: 'Executive Presence',
    decisionCommunication: 'Decyzje'
  };
  const lowestDim = Object.entries(dims)
    .map(([k, v]) => [k, parseDim(v).score])
    .filter(([, s]) => s !== null)
    .sort((a, b) => a[1] - b[1])[0] || null;

  const wpm = rep.voiceCoach?.objectiveMeasurements?.paceWpm;
  const paceSource = rep.voiceCoach?.objectiveMeasurements?.paceSource;
  const perf = rep.meetingPerformanceCoach || {};

  const kpis = el('div', '', 'kpi-grid');

  // KPI 1: Executive + Delta
  const k1 = el('div', '', 'kpi-card');
  k1.append(el('div', 'Werdykt Executive (1–5)', 'wallet-title'));
  const k1Val = el('div', Number.isFinite(curExec) ? `${curExec} / 5` : 'n/a', `kpi-value ${scoreColorClass(curExec)}`);
  if (delta !== null) {
    const cls = delta > 0 ? 'delta-up' : (delta < 0 ? 'delta-down' : 'delta-flat');
    k1Val.append(el('span', `${delta >= 0 ? '+' : ''}${delta} vs poprz.`, `delta-pill ${cls}`));
  }
  k1.append(k1Val, el('div', data.previousReportMeta ? `Poprz.: ${data.previousReportMeta.title || ''}` : 'Pierwszy raport w profilu', 'muted-text'));
  kpis.append(k1);

  // KPI 2: Najniższy wymiar lub Do ćwiczeń
  const k2 = el('div', '', 'kpi-card');
  k2.append(
    el('div', lowestDim ? 'Najsłabszy wymiar' : 'Do powtórek', 'wallet-title'),
    el('div', lowestDim ? `${lowestDim[1]} / 5` : `${data.duePlan?.dueTotalCount ?? 0} kart`, 'kpi-value'),
    el('div', lowestDim ? (dimLabels[lowestDim[0]] || lowestDim[0]) : `${data.duePlan?.selectedMinutes ?? 0} min na dziś`, 'muted-text')
  );
  kpis.append(k2);

  // KPI 3: Emisja głosu DSP
  const k3 = el('div', '', 'kpi-card');
  const wpmNum = wpm ? Math.round(Number(wpm)) : null;
  const wpmHint = !wpmNum ? 'brak pomiaru' : 'Szacunek; źródło nie jest jednoznaczne.';
  k3.append(
    el('div', paceSource === 'transcript' ? 'Tempo z transkrypcji (szacunek)' : 'Tempo mowy (szacunek)', 'wallet-title'),
    el('div', wpmNum ? `${wpmNum} WPM` : 'brak pomiaru', 'kpi-value'),
    el('div', wpmHint, 'muted-text')
  );
  kpis.append(k3);

  // KPI 4: Skuteczność spotkania + ćwiczenia
  const k4 = el('div', '', 'kpi-card');
  k4.append(
    el('div', 'Skuteczność i trening', 'wallet-title'),
    el('div', `${perf.overallScore ?? '?'} / 5 · ${data.duePlan?.dueTotalCount ?? 0} ćwiczeń`, 'kpi-value'),
    el('div', `Szacowany potencjał skrócenia · ${perf.estimatedWasteCostPln ?? '—'} PLN (140 PLN/h)`, 'muted-text')
  );
  kpis.append(k4);
  body.append(kpis);

  // Rozliczenie z poprzednich lekcji + Główny wzorzec nawykowy (1-on-1 Coaching)
  const cont = rep.executiveCoach?.continuityCheck;
  const habit = rep.executiveCoach?.dominantHabit;
  if (cont || habit) {
    const coachBox = el('div', '', 'form-stack');
    if (cont?.previousFocus) {
      const verdictCls = cont.verdict === 'Poprawa' ? 'gate-ok' : (cont.verdict === 'Regres' ? 'gate-warn' : 'gate-na');
      const row = el('div', '', 'bench-row');
      const hdr = el('div', '', 'bench-hdr');
      hdr.append(el('strong', `Kontynuacja lekcji: ${cont.previousFocus}`), el('span', cont.verdict || 'Sprawdzenie', `gate-badge ${verdictCls}`));
      row.append(hdr);
      if (cont.observedOnThisMeeting) row.append(el('p', cont.observedOnThisMeeting, 'muted-text'));
      coachBox.append(row);
    }
    if (habit?.name) {
      const hRow = el('div', '', 'bench-row');
      hRow.append(
        el('div', `GŁÓWNY WZORZEC NAWYKOWY${habit.count ? ` (${habit.count}x na spotkaniu)` : ''}`, 'wallet-title'),
        el('p', habit.name)
      );
      if (habit.businessImpact) hRow.append(el('div', `Skutek biznesowy: ${habit.businessImpact}`, 'diag-box'));
      if (habit.weeklyRule) hRow.append(el('div', `Zasada na kolejny tydzień: ${habit.weeklyRule}`, 'tip-box'));
      coachBox.append(hRow);
    }
    body.append(cardSection('Lekcja 1:1 — diagnoza nawyku i ciągłość postępów', coachBox));
  }

  // Największa dźwignia komunikacyjna
  const topRewrite = (rep.executiveCoach?.rewrites || [])[0] || null;
  if (topRewrite) {
    const lev = el('div', '', 'form-stack');
    const tsLabel = fmtMs(topRewrite.timestampMs);
    lev.append(
      el('p', `${tsLabel ? `[${tsLabel}] ` : ''}${topRewrite.weaknessReason || topRewrite.rationale || (rep.postMeetingSummary?.topImprovements || [])[0] || 'Przeformuluj wypowiedź do zasady BLUF.'}`),
      el('div', `Co powiedziałeś: "${topRewrite.originalUtterance}"`, 'quote-box before'),
      el('div', `Wersja Executive (${topRewrite.framework || 'BLUF'}): "${topRewrite.improvedExecutiveVersion}"`, 'quote-box after')
    );
    const lBtns = el('div', '', 'btn-row');
    if (data.localAudioAvailable && topRewrite.timestampMs !== null && topRewrite.timestampMs !== undefined) {
      const playBtn = el('button', `▶ Odsłuchaj ${tsLabel || '00:00'}`, 'mini-btn');
      playBtn.onclick = () => playAtSeconds(Math.round(topRewrite.timestampMs / 1000));
      lBtns.append(playBtn);
    }
    const smBtn = el('button', '+ Dodaj do ćwiczeń', 'mini-btn btn-accent');
    smBtn.onclick = () => addRewriteToSm2({
      category: 'bluf_summary',
      prompt: `Zastąp wypowiedź z ${tsLabel || 'spotkania'} w formacie ${topRewrite.framework || 'BLUF'}: "${topRewrite.originalUtterance}"`,
      referenceAnswer: topRewrite.improvedExecutiveVersion,
      reportId: rep.reportId
    });
    lBtns.append(smBtn);
    lev.append(lBtns);
    body.append(cardSection('Największa dźwignia na kolejne spotkanie', lev));
  }

  // 3 konkretne zmiany (Dowód -> Akcja)
  const changes = el('div', '', 'form-stack');
  const rewrites = rep.executiveCoach?.rewrites || [];
  const voiceNotes = rep.voiceCoach?.subjectiveObservations?.notes || [];
  const changeRows = [];
  for (const rw of rewrites.slice(0, 2)) {
    changeRows.push({
      tag: `Executive · ${fmtMs(rw.timestampMs) || 'BLUF'}`,
      text: `${rw.rationale || rw.weaknessReason || rw.improvedExecutiveVersion}`,
      view: 'executive_coach'
    });
  }
  if (voiceNotes[0]) {
    changeRows.push({ tag: 'Voice · Audio', text: voiceNotes[0], view: 'voice_coach' });
  }
  for (const imp of (rep.postMeetingSummary?.topImprovements || [])) {
    if (changeRows.length >= 3) break;
    changeRows.push({ tag: 'Executive', text: imp, view: 'executive_coach' });
  }
  if (!changeRows.length) {
    changes.append(el('p', rep.executiveCoach?.summary || 'Brak uwag.', 'muted-text'));
  } else {
    for (const row of changeRows.slice(0, 3)) {
      const rEl = el('div', '', 'bench-hdr');
      rEl.append(el('span', `[${row.tag}] ${row.text}`));
      const goBtn = el('button', 'Szczegóły →', 'mini-btn');
      goBtn.onclick = () => void loadView(row.view);
      rEl.append(goBtn);
      changes.append(rEl);
    }
  }
  body.append(cardSection('3 konkretne zmiany (Dowód → Akcja)', changes));

  if (rep.postMeetingSummary?.nextDayDrill) {
    const ds = rep.postMeetingSummary.drillSpec || {};
    const drillBox = el('div', '', 'form-stack');
    drillBox.append(el('p', rep.postMeetingSummary.nextDayDrill));
    if (ds.passCriteria) drillBox.append(el('div', `Kryterium zaliczenia (${ds.targetDurationSec || 35} s): ${ds.passCriteria}`, 'tip-box'));
    const row = el('div', '', 'btn-row');
    const goAb = el('button', 'Przećwicz teraz w A/B →', 'btn-primary mini-btn');
    goAb.onclick = () => launchAbTrainingFromReport({
      title: ds.title || 'Ćwiczenie dnia z raportu',
      prompt: rep.postMeetingSummary.nextDayDrill,
      referenceExcerpt: ds.referenceExcerpt || '',
      passCriteria: ds.passCriteria || '',
      targetDurationSec: ds.targetDurationSec || 35,
      recordId: data.activeRecordId
    });
    const goTrain = el('button', `Talia ćwiczeń (${data.duePlan?.dueTotalCount ?? 0} kart)`, 'btn-accent mini-btn');
    goTrain.onclick = () => void loadView('training_center');
    row.append(goAb, goTrain);
    drillBox.append(row);
    body.append(cardSection('Ćwiczenie na kolejny dzień (5 min)', drillBox));
  }
}

function buildNotionSyncSection(data, body) {
  const rep = data.latestReport;
  if (!rep || !data.notionSyncConfigured) return;

  const box = el('div', '', 'form-stack');
  const targets = Array.isArray(data.notionTargets) ? data.notionTargets : [];
  const targetSel = el('select');
  for (const t of targets) {
    const o = el('option', `${t.label} (${t.kind})`);
    o.value = JSON.stringify({ id: t.id, kind: t.kind, label: t.label });
    targetSel.append(o);
  }
  const customOpt = el('option', 'Własne ID strony Notion...');
  customOpt.value = '__custom__';
  targetSel.append(customOpt);

  const customInput = el('input');
  customInput.placeholder = 'Wklej ID lub URL docelowej strony Notion...';
  customInput.hidden = targets.length > 0;
  targetSel.onchange = () => {
    customInput.hidden = targetSel.value !== '__custom__';
  };

  const previewBox = el('pre', 'Kliknij „Podgląd wpisu”, aby zobaczyć dokładną zanonimizowaną treść bez surowej transkrypcji.', 'quote-box');
  previewBox.style.whiteSpace = 'pre-wrap';

  const confirmPreviewChk = el('input'); confirmPreviewChk.type = 'checkbox';
  const consentChk = el('input'); consentChk.type = 'checkbox';
  const aiChk = el('input'); aiChk.type = 'checkbox';
  const cPrevLbl = el('label', '', 'form-inline'); cPrevLbl.append(confirmPreviewChk, el('span', 'Potwierdzam podgląd — brak surowej transkrypcji i audio'));
  const cRecLbl = el('label', '', 'form-inline'); cRecLbl.append(consentChk, el('span', 'Mam zgodę na eksport wyników w tym profilu'));
  const cAiLbl = el('label', '', 'form-inline'); cAiLbl.append(aiChk, el('span', 'Zezwalam na zapis podsumowania do Notion'));

  const getSelectedTarget = () => {
    if (targetSel.value && targetSel.value !== '__custom__') {
      return JSON.parse(targetSel.value);
    }
    const raw = customInput.value.trim();
    return raw ? { id: raw, kind: 'page', label: 'Wybrana strona Notion' } : null;
  };

  const btnRow = el('div', '', 'btn-row');
  const prevBtn = el('button', 'Podgląd wpisu do Notion');
  const commitBtn = el('button', 'Wyślij podsumowanie do Notion', 'btn-accent');
  btnRow.append(prevBtn, commitBtn);

  prevBtn.onclick = async () => {
    const target = getSelectedTarget();
    if (!target) {
      previewBox.textContent = 'Wybierz cel z listy lub podaj ID strony Notion.';
      return;
    }
    try {
      const res = await coachApi({
        action: 'notion_preview',
        profileId: $('profileSelect').value,
        recordId: data.activeRecordId || undefined,
        target
      });
      if (!res.allowed) {
        previewBox.textContent = `Zablokowano przez izolację profilu: ${res.reason}`;
      } else {
        previewBox.textContent = `${res.preview.title}\n\n${res.preview.previewMarkdown}`;
      }
    } catch (err) {
      previewBox.textContent = `Błąd podglądu: ${err.message}`;
    }
  };

  commitBtn.onclick = async () => {
    const target = getSelectedTarget();
    if (!target) {
      showToast('Wybierz docelową stronę Notion.');
      return;
    }
    try {
      const res = await coachApi({
        action: 'notion_commit',
        profileId: $('profileSelect').value,
        recordId: data.activeRecordId || undefined,
        target,
        userConfirmedPreview: confirmPreviewChk.checked,
        recordingConsent: consentChk.checked,
        cloudAiAuthorized: aiChk.checked
      });
      if (res.ok) {
        showToast(res.demo ? 'Zapisano podsumowanie w trybie testowym (brak tokenu Notion).' : 'Wysłano zanonimizowane podsumowanie do Notion!');
      } else {
        showToast(`Wstrzymano zapis do Notion: ${res.code || res.reason || 'sprawdź zgody'}`);
      }
    } catch (err) {
      showToast(`Błąd zapisu do Notion: ${err.message}`);
    }
  };

  box.append(el('label', 'Docelowa strona / baza Notion (izolowana per profil):'), targetSel, customInput, btnRow, previewBox, cPrevLbl, cRecLbl, cAiLbl);
  body.append(cardSection('Opcjonalna synchronizacja podsumowania z Notion', box));
}

function renderMeetingReview(data, body) {
  const rep = data.latestReport;
  if (!rep) {
    body.append(cardSection('Brak raportów', el('p', 'Brak danych w tym profilu.', 'muted-text')));
    return;
  }
  buildAudioPlayerBar(data, body);
  const perf = rep.meetingPerformanceCoach || {};
  const gatesGrid = el('div', '', 'gate-grid');
  const gateDefs = [
    ['Cel spotkania', perf.goalAchieved],
    ['Właściciele zadań', perf.ownersAssigned],
    ['Konkretne terminy', perf.deadlinesSpecified]
  ];
  for (const [lbl, val] of gateDefs) {
    const gc = el('div', '', 'gate-card');
    const badgeText = val === true ? 'TAK' : (val === false ? 'BRAK (!)' : 'NIEOCENIONO');
    const badgeCls = val === true ? 'gate-ok' : (val === false ? 'gate-warn' : 'gate-na');
    gc.append(el('div', badgeText, `gate-badge ${badgeCls}`), el('div', lbl));
    gatesGrid.append(gc);
  }
  const wasteCard = el('div', '', 'gate-card');
  const wasteMin = perf.estimatedWasteMinutes ?? '—';
  wasteCard.append(
    el('div', `${wasteMin} min / ${perf.estimatedWasteCostPln ?? '—'} PLN`, `gate-badge ${wasteMin > 0 ? 'gate-warn' : 'gate-ok'}`),
    el('div', 'Potencjał skrócenia (140 PLN/h)')
  );
  gatesGrid.append(wasteCard);

  body.append(cardSection(`4 bramki prowadzenia spotkania (ocena ${perf.overallScore ?? 'brak'}/5)`,
    gatesGrid,
    el('p',perf.evidenceQuote?'Podstawa oceny · „'+perf.evidenceQuote+'”':'','muted-text'),
    el('p',perf.wasteEvidence?.length?'Fragmenty do sprawdzenia · '+perf.wasteEvidence.map(x=>fmtMs(x.startMs)+'–'+fmtMs(x.endMs)).join(', ')+'. Podany czas to szacunek modelu.':'','muted-text'),
    el('p', perf.timeSavingTip ? `Rekomendacja oszczędności czasu: ${perf.timeSavingTip}` : (rep.executiveCoach?.summary || ''), 'muted-text')
  ));

  const rm = rep.executiveCoach?.rhetoricMetrics || {};
  const rmParts = [];
  if (perf.blufLatencyAvgSec !== null && perf.blufLatencyAvgSec !== undefined) rmParts.push(`Czas do tezy · ${perf.blufLatencyAvgSec} s (${perf.blufSource==='aligned_words'?'wg czasów słów, prób '+perf.blufSamples:'szacunek'})`);
  if (rm.talkSharePct !== null && rm.talkSharePct !== undefined) rmParts.push(`Udział w liczbie słów · ${rm.talkSharePct}%`);
  if (rm.hedgingPer100Words !== undefined) rmParts.push(`Zmiękczenia / 100 słów: ${rm.hedgingPer100Words}`);
  if (rm.openQuestionCount !== undefined) rmParts.push(`Pytania otwarte: ${rm.openQuestionCount}`);
  if (rm.longestMonologueSec) rmParts.push(`Najdłuższy monolog: ${rm.longestMonologueSec} s`);
  if (rmParts.length) {
    body.append(cardSection('Metryki retoryki i sterowania spotkaniem', el('p', rmParts.join(' · '))));
  }

  if ((perf.openDecisions || []).length) {
    body.append(cardSection('Co zostało bez decyzji / wymaga domknięcia', bulletList(perf.openDecisions, '')));
  }

  const timeline = el('div', '', 'form-stack');
  for (const rw of (rep.executiveCoach?.rewrites || [])) {
    const row = el('div', '', 'bench-hdr');
    const ts = fmtMs(rw.timestampMs) || '00:00';
    row.append(el('span', `[${ts} · ${rw.framework || 'BLUF'}] ${rw.weaknessReason || rw.rationale || rw.improvedExecutiveVersion}`));
    if (data.localAudioAvailable && rw.timestampMs !== null && rw.timestampMs !== undefined) {
      const b = el('button', `▶ ${ts}`, 'mini-btn');
      b.onclick = () => playAtSeconds(Math.round(rw.timestampMs / 1000));
      row.append(b);
    }
    timeline.append(row);
  }
  if (timeline.childElementCount) {
    body.append(cardSection('Oś czasu momentów krytycznych', timeline));
  }
  renderCrossCorrelation(rep, data, body);

  body.append(cardSection('Działania i ustalenia po spotkaniu', bulletList(rep.postMeetingSummary?.topActions, 'Brak listy działań.')));
  buildNotionSyncSection(data, body);
}

function buildBenchmarkRow({ title, value, unit, minOk, maxOk, maxScale }) {
  const row = el('div', '', 'bench-row');
  const num = Number(value);
  const hasVal = value !== null && value !== undefined && Number.isFinite(num);
  let statusTxt = 'brak pomiaru';
  if (hasVal) {
    if (num < minOk) statusTxt = `poniżej normy (${minOk}–${maxOk} ${unit})`;
    else if (num > maxOk) statusTxt = `powyżej normy (${minOk}–${maxOk} ${unit})`;
    else statusTxt = `w normie (${minOk}–${maxOk} ${unit})`;
  }
  const hdr = el('div', '', 'bench-hdr');
  hdr.append(
    el('strong', `${title}: ${hasVal ? `${Math.round(num * 10) / 10} ${unit}` : 'n/a'}`),
    el('span', statusTxt, 'muted-text')
  );
  row.append(hdr);
  if (hasVal) {
    const track = el('div', '', 'bench-track');
    const zone = el('div', '', 'bench-zone');
    zone.style.left = `${Math.max(0, Math.min(100, (minOk / maxScale) * 100))}%`;
    zone.style.width = `${Math.max(4, Math.min(100, ((maxOk - minOk) / maxScale) * 100))}%`;
    const pin = el('div', '', 'bench-pin');
    pin.style.left = `${Math.max(2, Math.min(98, (num / maxScale) * 100))}%`;
    track.append(zone, pin);
    row.append(track);
  }
  return row;
}

function reviewOptions(azureConfigured=false){
  const panel=el('details','','lesson-detail');
  const deep=el('input'); deep.type='checkbox';
  const label=el('label','','form-inline');
  label.append(deep,el('span','Pogłębiona analiza · do dwóch dodatkowych odsłuchów po 30 s i porównanie tempa przy obiekcjach'));
  const words=el('input');words.type='file';words.accept='.json';words.setAttribute('aria-label','Czasy słów JSON');
  panel.append(el('summary','Dodatkowy odsłuch i czasy słów'),label,
    el('p','Dodatkowe odsłuchy są płatne. Sprawdź koszt przed wysłaniem.','muted-text'),
    el('p','Opcjonalnie wczytaj czasy słów z oryginalnego nagrania (JSON, milisekundy). Przykładowy format'),
    el('code','[{"text":"Proponuję","startMs":300,"endMs":850}]'),words);
  const azure=el('input');azure.type='checkbox';azure.disabled=!azureConfigured;
  const opt=el('label','','form-inline');
  opt.append(azure,el('span','Zezwalam na wysłanie do Azure Speech do dwóch fragmentów wraz z tekstem (maks. 30 s każdy). Osobna opłata poza budżetem OpenAI.'));
  panel.append(el('p','Dla wybranych wypowiedzi Astra może oszacować czas słów. To przybliżenie.','muted-text'),opt);
  if(!azureConfigured)panel.append(el('p','Do niezależnej oceny wymowy potrzebne są AZURE_SPEECH_KEY i AZURE_SPEECH_REGION.','muted-text'));
  return {panel,deep,azure,takeConsent(){const value=azure.checked&&!azure.disabled;azure.checked=false;return value;},async read(){
    if(!words.files?.length)return null;
    const f=words.files[0];
    if(f.size>1500000)throw Error('invalid_word_timing');
    try{
      const data=JSON.parse(await f.text());
      if(!Array.isArray(data)||!data.length)throw Error();
      return data.map(({text,startMs,endMs})=>({text,startMs,endMs}));
    }catch{throw Error('invalid_word_timing');}
  }};
}
function timingLabel(source){
  return ({import:'Czas z pliku słów',word_checked:'Czas z pliku słów',astra:'Czas oszacowany przez Astrę',
    astra_estimate:'Czas oszacowany przez Astrę',azure:'Dopasowanie Azure',azure_checked:'Dopasowanie Azure',
    turn_checked:'Czas AI w wypowiedzi'})[source]||'Czas AI bez transkrypcji';
}

function renderFocusPlan(rep,data,body){
  const plan=rep.focusPlan;
  if(!plan||!rep.audioCoverage?.confirmed||rep.isSimulation)return;
  if(plan.followUp?.length){
    const changes=el('div','','form-stack');
    for(const f of plan.followUp){
      const suffix=f.unit==='%'?' p.p.':' '+f.unit;
      changes.append(el('p',f.label+' · '+f.before+f.unit+' → '+(f.now==null?'brak porównywalnego pomiaru':
        f.now+f.unit+' ('+(f.change>0?'+':'')+f.change+suffix+')')));
    }
    changes.append(el('p','Poprzednia analiza z '+new Date(plan.followUp[0].previousDate).toLocaleDateString('pl-PL')+
      ' · ten sam profil, język i tryb. Wynik AI dotyczy całej próbki.','muted-text'));
    body.append(cardSection('Co zmieniło się od poprzedniej analizy',changes));
  }
  if(!plan.items?.length)return;
  const stack=el('div','','form-stack');
  for(const [index,item] of plan.items.entries()){
    const card=el('div','','rewrite-card');
    const lead=[Number.isFinite(item.startMs)?fmtMs(item.startMs):'',item.recurring?'Powraca w nagraniach':'',
      item.repeated?'Dwa zgodne odsłuchy':''].filter(Boolean).join(' · ');
    card.append(el('h3',(index+1)+'. '+item.title));
    if(lead)card.append(el('div',lead,'wallet-title'));
    if(item.observation)card.append(el('p',item.observation));
    if(item.original)card.append(el('p','„'+item.original+'”','spoken-line'));
    if(item.reference)card.append(speechLine(item.reference));
    card.append(el('p',item.exercise),el('p','Sprawdź · '+item.criterion,'tip-box'));
    if(Number.isFinite(item.value))card.append(el('p','Do porównania · '+item.label+' · '+item.value+item.unit,'muted-text'));
    const practice=el('button','Przećwicz teraz · 5 min','mini-btn');
    practice.onclick=()=>launchAbTrainingFromReport({title:item.title,recordId:data.activeRecordId,turnId:item.turnId,
      hasA:!!rep.lesson?.moments?.some(m=>m.turnId===item.turnId&&m.metrics),targetDurationSec:30,
      prompt:[item.exercise,item.original].filter(Boolean).join(' · '),referenceExcerpt:item.reference,passCriteria:item.criterion});
    card.append(practice);stack.append(card);
  }
  body.append(cardSection('Plan na jutro · '+plan.items.length*5+' min',stack));
}

function renderIndependent(rep,body){
  const review=rep.independentReview;
  if(!review)return;
  const stack=el('div','','form-stack');
  const states={unavailable:'Brak wyniku. Sprawdź sygnał i połączenie z usługą.',not_configured:'Brak konfiguracji.',
    mismatch:'Pominięto wynik z rozbieżnością tekstu lub czasu.',no_eligible_turn:'Brak odpowiedniego fragmentu mowy.',
    matched:'Słowa z najniższym wynikiem w próbce. Odsłuchaj je przed wyciągnięciem wniosków.'};
  stack.append(el('p',states[review.status]||'Brak wyniku.'));
  for(const sample of review.samples||[]){
    stack.append(el('div',fmtMs(sample.startMs)+' · '+sample.count+' słów','wallet-title'));
    if(!sample.findings?.length)stack.append(el('p','Dopasowano czas słów. Brak ocen liczbowych.'));
    for(const x of sample.findings||[]){
      const phrase=el('strong',x.text+' · '+x.score+'/100');
      const line=el('div','','rewrite-card');
      line.append(phrase);
      if(x.phonemes?.length)line.append(el('p',x.phonemes.map(p=>(p.symbol?'/'+p.symbol+'/':'Głoska nr '+p.position)+' · '+p.score+'/100').join('   '),'muted-text'));
      if(activeAudioEl){
        const play=el('button','Posłuchaj · '+fmtMs(x.startMs),'mini-btn');
        play.onclick=()=>playLessonClip({...x,startMs:Math.max(0,x.startMs-1400)},phrase,x.startMs);line.append(play);
      }
      stack.append(line);
    }
  }
  body.append(cardSection('Wymowa · Azure Speech',stack));
}

function renderCrossCorrelation(rep, data, body) {
  const cc = rep?.crossCorrelation;
  if (!cc || cc.status !== 'evaluated' || !Array.isArray(cc.items) || !cc.items.length) return;
  const wrap = el('div', '', 'form-stack');
  if (cc.summary) wrap.append(el('p', cc.summary, 'muted-text'));
  for (const item of cc.items) {
    const card = el('div', '', 'rewrite-card');
    const ts = fmtMs(item.timestampMs);
    const hdr = el('div', '', 'bench-hdr');
    hdr.append(el('div', `${ts ? `[${ts}] ` : ''}${item.co?.area || 'Treść'} × Głos`, 'wallet-title'));
    if (data.localAudioAvailable && item.timestampMs !== null && item.timestampMs !== undefined) {
      const pBtn = el('button', `▶ Odsłuchaj ${ts || '00:00'}`, 'mini-btn');
      pBtn.onclick = () => playAtSeconds(Math.round(item.timestampMs / 1000));
      hdr.append(pBtn);
    }
    card.append(hdr);
    if (item.co?.quote) card.append(el('div', `CO (treść): „${item.co.quote}”`, 'quote-box before'));
    const jakParts = [...(item.jak?.signals || [])];
    if (item.jak?.metrics?.wpm) jakParts.push(`${item.jak.metrics.wpm} WPM`);
    if (jakParts.length) card.append(el('p', `JAK (głos/DSP): ${jakParts.join(' · ')}`));
    if (item.reakcja?.excerpt) card.append(el('p', `REAKCJA rozmówcy: „${item.reakcja.excerpt}”`, 'muted-text'));
    if (item.coachingLink) card.append(el('div', item.coachingLink, 'diag-box'));
    if (item.combinedDrill) card.append(el('div', `Ćwiczenie łączone: ${item.combinedDrill}`, 'tip-box'));
    wrap.append(card);
  }
  body.append(cardSection('Korelacja treści i głosu (CO × JAK × REAKCJA)', wrap));
}

function renderListeningReport(rep,body){
  const c=rep?.audioCoverage;
  if(!c)return;
  const full=c.parts.filter(p=>p.kind==='overview');
  const extra=c.parts.filter(p=>p.kind==='detail');
  const status=c.confirmed?'API potwierdziło użycie audio dla wszystkich części':c.complete?
    'Model zwrócił ocenę. Brak pełnego potwierdzenia zużycia audio w API.':'Niepełna ocena głosu. Sprawdź części nagrania.';
  const detail=el('details','','lesson-detail');
  detail.append(el('summary','Zakres odsłuchu · czas na ścieżce mówcy'));
  const states={tokens:'potwierdzone tokeny audio',response_only:'odpowiedź bez licznika audio',not_evaluated:'brak oceny',no_audio:'zero tokenów audio'};
  for(const p of c.parts)detail.append(el('p',(p.kind==='detail'?'Powtórka':'Fragment')+' · '+fmtMs(p.startMs)+'–'+fmtMs(p.endMs)+' · '+states[p.state]+(p.audioTokens>0?' ('+p.audioTokens+')':'')+' · '+(p.modelId||'brak modelu')));
  body.append(cardSection('Zakres analizy nagrania',el('p',status,c.confirmed?'tip-box':'diag-box'),
    el('p',full.length+' części · '+c.minutes.toFixed(1)+' min z wynikiem · '+extra.length+' dodatkowych odsłuchów'),detail));
  renderIndependent(rep,body);
  const review=rep.voiceReview;
  if(!review)return;
  const labels={logical_stress:'Akcent logiczny',ending_swallowing:'Końcówki słów',nasal_endings:'Samogłoski nosowe',
    sibilant_series_merge:'Głoski syczące i szumiące',consonant_cluster_reduction:'Grupy spółgłosek',
    vowel_reduction:'Samogłoski',lexical_stress:'Akcent wyrazowy',english_sound:'Wymowa angielska',
    delivery_strength:'Mocna strona',pace_rush:'Przyspieszenie',ending_fade:'Cichnąca fraza',audible_breath:'Słyszalny wdech'};
  for(const [title,rows] of [['Co warto zachować',review.keep],['Co przećwiczyć',review.practice]]){
    if(!rows?.length)continue;
    const box=el('div','','form-stack');
    for(const x of rows){
      const card=el('div','','rewrite-card');
      const phrase=el('strong','„'+x.word+'”');
      card.append(el('div',labels[x.kind]+' · '+fmtMs(x.startMs)+' · '+timingLabel(x.source),'muted-text'),phrase,el('p',x.note));
      if(x.repeated)card.append(el('p',x.soundPair?'Hipoteza z dwóch odsłuchów · oczekiwane „'+x.soundPair.target+'”, słyszane „'+x.soundPair.heard+'”.':'Dwa zgodne odsłuchy tego samego fragmentu.','tip-box'));
      for(const [label,v] of [['Korekta',x.correction],['Ćwiczenie',x.exercise],['Sprawdź',x.criterion]])if(v)card.append(el('p',label+' · '+v));
      const play=el('button',activeAudioEl?'Posłuchaj w kontekście':'Brak lokalnego nagrania','mini-btn');
      play.disabled=!activeAudioEl;
      play.onclick=()=>playLessonClip({...x,startMs:Math.max(0,x.startMs-1800)},phrase,x.startMs);
      card.append(play);box.append(card);
    }
    body.append(cardSection(title,box));
  }
  const p=review.pressure;
  if(review.wordTimes?.length){
    const counts=new Map();
    for(const x of review.wordTimes)counts.set(x.source||'import',(counts.get(x.source||'import')||0)+x.count);
    body.append(cardSection('Dopasowanie tekstu',...[...counts].map(([key,n])=>el('p',timingLabel(key)+' · '+n+' słów'))));
  }
  if(p) body.append(cardSection('Tempo po obiekcji',el('p','Po obiekcji klienta · '+p.challenge+' słów/min ('+p.n+' wypowiedzi). Pozostałe wypowiedzi · '+p.regular+' słów/min ('+p.other+').'),
    el('p','Przykłady · '+p.examples.map(x=>fmtMs(x.startMs)).join(', ')+'. Obiekcje rozpoznano po słowach rozmówcy. To porównanie tempa, bez oceny emocji.','muted-text')));
  if(p?.measures?.length){
    const labels={pitchMeanHz:'Średnia wysokość głosu (Hz)',pitchDeltaHz:'Odchylenie od własnej bazy (Hz)',pauseCount600ms:'Pauzy ≥600 ms na odpowiedź',fadePct:'Cichnące końcówki (%)',blufLatencySec:'Czas do tezy (s)'};
    body.append(cardSection('Po obiekcji a pozostałe odpowiedzi',...p.measures.map(x=>el('p',labels[x.key]+' · '+x.challenge+' (n='+x.n+') wobec '+x.regular+' (n='+x.other+')'))));
  }
  const h=rep.memory?.history90;
  if(!h?.history?.length&&!h?.recurringKinds?.length&&!h?.sounds?.length&&!h?.checkpoints?.length&&!h?.profile?.n)return;
  const hist=el('div','','form-stack');
  const names={paceWpm:'Słów/min',fadePct:'Cichnące końcówki (%)',pressureWpm:'Słów/min po obiekcji',diction:'Dykcja',intonation:'Intonacja'};
  if(h.profile?.n){
    const labels={dictionScore:'Dykcja',intonationScore:'Intonacja',sentenceEndingsQualityScore:'Końcówki zdań',timbreScore:'Barwa głosu'};
    const types={individual:'Rozmowy 1:1',status:'Spotkania statusowe',negotiation:'Negocjacje',steering:'Komitety sterujące',workshop:'Warsztaty',escalation:'Eskalacje'};
    hist.append(el('strong','Twój profil głosowy · liczba spotkań: '+h.profile.n),
      el('p','Mediany ocen AI w skali 1–5. Każda cecha wymaga co najmniej trzech ocen z różnych spotkań.','muted-text'));
    const format=x=>x.value.toLocaleString('pl-PL')+'/5 (n = '+x.n+')';
    if(!h.profile.scores.length)hist.append(el('p','Za mało ocen, aby wyznaczyć profil.'));
    for(const x of h.profile.scores)hist.append(el('div',labels[x.key]+' · '+format(x)));
    hist.append(el('strong','Porównanie typów spotkań'),el('p','Typ wynika z tytułu. Niejasne tytuły uwzględniamy tylko w profilu ogólnym.','muted-text'));
    let compared=false;
    for(const x of h.profile.scores){
      const matches=h.groups.flatMap(g=>g.scores.filter(y=>y.key===x.key).map(y=>types[g.key]+' · '+format(y)));
      if(matches.length<2)continue;
      compared=true;
      hist.append(el('strong',labels[x.key]),...matches.map(text=>el('div',text)));
    }
    if(!compared)hist.append(el('p','Potrzebujesz po trzy oceny tej samej cechy w dwóch typach spotkań.'));
  }
  if(h.sounds?.length){
    hist.append(el('strong','Powtarzające się różnice w wymowie'));
    for(const x of h.sounds)hist.append(el('p','„'+x.word+'” · oczekiwane „'+x.target+'”, słyszane „'+x.heard+'” · liczba spotkań z tą parą głosek: '+x.meetings));
    hist.append(el('p','To hipotezy z dwóch odsłuchów każdego fragmentu. Odsłuchaj przykład i powtórz słowo w zdaniu.','muted-text'));
  }
  if(h.checkpoints?.length){
    hist.append(el('strong','Zmiany względem wcześniejszych spotkań'),el('p','Porównanie z najbliższym dostępnym pomiarem. Różnice mogą wynikać także z tematu rozmowy.','muted-text'));
    for(const point of h.checkpoints){
      hist.append(el('strong','Około '+point.days+' dni temu · '+point.date));
      for(const m of point.metrics)hist.append(el('div',names[m.key]+' · '+m.before+' → '+m.now+' ('+(m.change>0?'+':'')+m.change+(m.key==='fadePct'?' p.p.':'')+')'));
    }
  }
  for(const m of h.history)hist.append(el('div',names[m.key]+' · mediana '+m.median+' z '+m.n+' spotkań → teraz '+m.now));
  for(const r of h.recurringKinds)hist.append(el('p',labels[r.kind]+' · zauważono także na '+r.previousCount+' wcześniejszych spotkaniach.'));
  body.append(cardSection('Ostatnie 90 dni · ten sam profil, język i tryb',hist));
}

const situations=[
  ['negotiation','Negocjacje','Klient prosi o 20% rabatu przy tym samym zakresie. Zaproponuj warunek i ustal kolejny krok.'],
  ['escalation','Eskalacja','Wdrożenie się opóźnia. Klient żąda gwarancji terminu. Podaj fakty, ryzyko i termin kolejnej informacji.'],
  ['board','Zarząd','Masz 30 sekund na przedstawienie rekomendacji. Podaj ryzyko oraz decyzję, której potrzebujesz.'],
  ['english','English · scope','Why should we pay for this change? Explain the impact and offer two options in English.']
];
function renderPairCoach(box,sc){
  if(!sc.lastResult?.pairId)return;
  if(sc.feedback){
    const f=sc.feedback;
    if(Number.isFinite(sc.chargedUsd))box.append(el('p','Rozliczono '+sc.chargedUsd.toFixed(4)+' USD.','muted-text'));
    box.append(el('p','Porównanie AI · A '+fmtMs(f.aMs)+' / B '+fmtMs(f.bMs)+(sc.tokenProof?' · potwierdzone tokeny audio':' · brak potwierdzenia tokenów audio'),'muted-text'));
    for(const [k,v] of [['Zachowaj',f.strength],['Różnica',f.change],['Ćwiczenie',f.exercise],['Kryterium',f.criterion]])box.append(el('p',k+' · '+v));
    if(f.clientReply){
      const next=el('button','Odpowiedz na kolejne pytanie','mini-btn');
      next.onclick=()=>launchAbTrainingFromReport({title:sc.title,scenario:sc.scenario,prompt:f.clientReply,passCriteria:f.criterion});
      box.append(el('p',f.clientReply,'quote-box'),next);
    }
    return;
  }
  const label=el('label','','form-inline'),consent=el('input');consent.type='checkbox';
  label.append(consent,el('span','Zezwalam na jednorazowe wysłanie nagrań A i B do OpenAI. Koszt szacunkowy do 0,10 USD według konfiguracji.'));
  const button=el('button','Porównaj oba nagrania w Astrze','mini-btn');button.disabled=true;
  const note=el('p','','muted-text');
  consent.onchange=()=>{button.disabled=!consent.checked;};
  button.onclick=async()=>{
    if(!consent.checked||sc!==pendingTrainingScenario||sc.profileId!==$('profileSelect').value)return;
    button.disabled=consent.disabled=true;
    note.textContent='Trwa porównanie obu prób…';
    try{
      const out=await coachApi({action:'review_training_pair',profileId:sc.profileId,pairId:sc.lastResult.pairId,
        recordingConsent:true,cloudAiAuthorized:true,scenario:sc.scenario});
      if(sc!==pendingTrainingScenario||sc.profileId!==$('profileSelect').value)return;
      if(!out.ok){note.textContent=formatCoachError(out.reason)+(out.chargedUsd!=null?' Rozliczono '+out.chargedUsd.toFixed(4)+' USD.':'');return;}
      sc.feedback=out.feedback;sc.chargedUsd=out.chargedUsd;sc.tokenProof=out.confirmed;void loadView('training_center');
    }catch(e){note.textContent=formatCoachError(e.message);}
    finally{consent.checked=false;consent.disabled=false;}
  };
  box.append(label,button,note);
}

function renderVoiceCoach(data, body) {
  const vc = data.latestReport?.voiceCoach;
  if(vc?.status==='evaluated'&&!vc.audioQualityBlocked)buildAudioPlayerBar(data,body);
  renderCrossCorrelation(data.latestReport, data, body);
  renderListeningReport(data.latestReport,body);
  if(vc?.audioQualityBlocked) {
    body.append(cardSection('Sprawdź mikrofon',el('p',vc.subjectiveObservations.timbreSummary,'diag-box')));
    return;
  }
  if (!vc || vc.status !== 'evaluated') {
    body.append(cardSection('Voice Coach niedostępny', el('p', `Powód: ${vc?.unavailableReason || 'brak toru audio (tryb tekstowy/PDF)'}. System nie generuje ocen akustycznych bez audio.`, 'muted-text')));
    return;
  }
  renderSimulationBanner(data.latestReport, body);
  const obj = vc.objectiveMeasurements || {};
  const subj = vc.subjectiveObservations || {};
  const preset = VOICE_PRESETS[voiceBenchmarkMode] || VOICE_PRESETS.clevel;

  const modeBar = el('div', '', 'filter-pills');
  for (const [k, def] of Object.entries(VOICE_PRESETS)) {
    const b = el('button', def.label, voiceBenchmarkMode === k ? 'active mini-btn' : 'mini-btn');
    b.onclick = () => {
      voiceBenchmarkMode = k;
      void loadView('voice_coach');
    };
    modeBar.append(b);
  }

  const benchList = el('div', '', 'bench-list');
  benchList.append(
    buildBenchmarkRow({ title: 'Śr. pauza między frazami', value: obj.avgPauseMs, unit: 'ms', minOk: preset.pauseMs[0], maxOk: preset.pauseMs[1], maxScale: preset.pauseMs[2] }),
    buildBenchmarkRow({ title: 'Zmienność intonacji (F0 stdDev)', value: obj.pitchStdDevHz, unit: 'Hz', minOk: preset.f0Std[0], maxOk: preset.f0Std[1], maxScale: preset.f0Std[2] }),
    buildBenchmarkRow({ title: 'Zakres dynamiki głosu', value: obj.dynamicRangeDb, unit: 'dB', minOk: preset.dynDb[0], maxOk: preset.dynDb[1], maxScale: preset.dynDb[2] })
  );
  const qualCls = !obj.qualityGrade ? 'gate-na' : (obj.qualityGrade === 'good' ? 'gate-ok' : 'gate-warn');
  const qualTxt = !obj.qualityGrade
    ? 'Jakość toru PCM: brak danych (użyto samego metrażu/AI)'
    : (obj.qualityGrade === 'good'
        ? `Jakość nagrania OK · SNR: ${obj.snrDb ?? 'n/a'} dB · Kliping: ${obj.clippingRatioPct ?? 0}%`
        : `Uwaga na jakość audio (${(obj.qualityWarnings || []).join(', ')}) · SNR: ${obj.snrDb ?? 'n/a'} dB · Kliping: ${obj.clippingRatioPct ?? 0}% — wyniki F0/dB mogą wymagać powtórzenia w cichszym otoczeniu.`);

  const qualWrap = el('div');
  qualWrap.append(el('span', qualTxt, `gate-badge ${qualCls}`));
  body.append(cardSection('Pomiary obiektywne DSP ($0.00) na tle normy biznesowej',
    qualWrap,
    modeBar,
    benchList,
    el('p', `Średnia wysokość głosu F0: ${obj.pitchMeanHz ? `${obj.pitchMeanHz} Hz` : 'n/a'}${obj.integratedLufs != null ? ` · Głośność (ITU-R BS.1770): ${obj.integratedLufs} LUFS${obj.peakDbfs != null ? ` (szczyt ${obj.peakDbfs} dBFS)` : ''}` : ''} · brak diagnoz medycznych.`, 'muted-text')
  ));

  body.append(cardSection('Szacunki wymagające weryfikacji',
    el('p', `Tempo ${obj.paceSource === 'transcript' ? 'z transkrypcji' : obj.paceSource === 'ai' ? 'według modelu' : '(źródło nieustalone)'}: ${obj.paceWpm == null ? 'brak pomiaru' : `${obj.paceWpm} WPM`} · Wypełniacze (szacunek modelu): ${obj.fillerWordCount == null ? 'brak danych' : obj.fillerWordCount}. Zweryfikuj szacunki w nagraniu.`, 'muted-text')
  ));

  const phraseGrid = el('div', '', 'gate-grid');
  const endBadgeCls = obj.endingFadeCount === null || obj.endingFadeCount === undefined
    ? 'gate-na'
    : (obj.endingFadeCount > 0 ? 'gate-warn' : 'gate-ok');
  const endCard = el('div', '', 'gate-card');
  endCard.append(
    el('span', obj.endingFadeCount !== null && obj.endingFadeCount !== undefined ? `Spadki: ${obj.endingFadeCount} (${obj.endingCadenceDropPct ?? 0}%)` : 'Brak PCM', `gate-badge ${endBadgeCls}`),
    el('div', 'Energia końcówek fraz (DSP)', 'wallet-title'),
    el('p', obj.endingFadeCount !== null && obj.endingFadeCount !== undefined
      ? `Śr. spadek na końcu frazy: ${obj.endingFadeDbAvg ?? 0} dB · Wznoszenia na końcach fraz: ${obj.endingUptalkCount ?? 0}; nie są oceną końców zdań.`
      : 'Prześlij WAV lub MP3 konwertowane przez WMF, aby zmierzyć spadki dB na końcach fraz.', 'muted-text')
  );
  phraseGrid.append(endCard);

  const breathSec = obj.maxBreathRunMs ? Number((obj.maxBreathRunMs / 1000).toFixed(1)) : null;
  const breathBadgeCls = breathSec === null ? 'gate-na' : (breathSec > 9.5 ? 'gate-warn' : 'gate-ok');
  const breathCard = el('div', '', 'gate-card');
  breathCard.append(
    el('span', breathSec !== null ? `Maks. ciąg: ${breathSec} s` : 'Brak PCM', `gate-badge ${breathBadgeCls}`),
    el('div', 'Podparcie oddechowe i frazy', 'wallet-title'),
    el('p', breathSec !== null
      ? `Frazy: ${obj.phraseCount ?? 0} · Śr. długość: ${obj.avgPhraseMs ? `${(obj.avgPhraseMs / 1000).toFixed(1)} s` : 'n/a'} (norma cięć < 9.5 s).`
      : 'Brak segmentacji oddechowej.', 'muted-text')
  );
  phraseGrid.append(breathCard);

  const pauseTotal = (obj.hesitationCount ?? 0) + (obj.rhetoricalCount ?? 0);
  const pauseBadgeCls = obj.hesitationCount === null || obj.hesitationCount === undefined
    ? 'gate-na'
    : ((obj.rhetoricalPauseRatioPct ?? 0) >= 40 || pauseTotal === 0 ? 'gate-ok' : 'gate-warn');
  const pauseCard = el('div', '', 'gate-card');
  pauseCard.append(
    el('span', obj.rhetoricalPauseRatioPct !== null && obj.rhetoricalPauseRatioPct !== undefined ? `Retoryczne: ${obj.rhetoricalPauseRatioPct}%` : 'Brak PCM', `gate-badge ${pauseBadgeCls}`),
    el('div', 'Długość pauz w nagraniu', 'wallet-title'),
    el('p', obj.hesitationCount !== null && obj.hesitationCount !== undefined
      ? `Długie (≥600 ms): ${obj.rhetoricalCount ?? 0} · Krótkie (300–599 ms): ${obj.hesitationCount ?? 0}. Długość pauzy nie rozpoznaje „yyy” ani intencji.`
      : 'Wymaga pełnego toru PCM.', 'muted-text')
  );
  phraseGrid.append(pauseCard);

  const paceSpreadCard = el('div', '', 'gate-card');
  const hasSyl = obj.syllableRateHz !== null && obj.syllableRateHz !== undefined;
  paceSpreadCard.append(
    el('span', hasSyl ? `${obj.syllableRateHz} syl/s (±${obj.paceVariabilityPct ?? 0}%)` : (obj.paceWpmStdDev ? `±${obj.paceWpmStdDev} WPM` : 'Brak PCM'), `gate-badge ${hasSyl || obj.paceWpmStdDev ? 'gate-ok' : 'gate-na'}`),
    el('div', 'Dynamika rytmu i zmienność tempa', 'wallet-title'),
    el('p', hasSyl
      ? `Rozrzut tempa fraz: ${obj.paceVariabilityPct ?? 0}% (stdDev ${obj.syllableRateStdDev ?? 0} syl/s · norma PL orientacyjnie 3.5–5.5 syl/s)${obj.paceWpmStdDev ? ` · wariancja tur: ±${obj.paceWpmStdDev} WPM` : ''}.`
      : (obj.paceWpmStdDev ? `Zmienność między turami: ±${obj.paceWpmStdDev} WPM.` : 'Brak danych rytmicznych.'), 'muted-text')
  );
  phraseGrid.append(paceSpreadCard);

  body.append(cardSection('Emisja głosu, oddech i kadencja (DSP $0.00)',
    phraseGrid,
    buildProsodyCanvas(obj.contour, abPracticeByRecord.get(data.activeRecordId || 'latest')?.practice?.contour || null)
  ));

  const timbreGrid = el('div', '', 'gate-grid');
  const tCentCard = el('div', '', 'gate-card');
  const tRatio = obj.warmthLowBandRatio;
  tCentCard.append(
    el('span', obj.spectralCentroidHz ? `${obj.spectralCentroidHz} Hz · ciepło ${tRatio ?? 'n/a'}` : 'Brak PCM', `gate-badge ${tRatio >= 1.0 ? 'gate-ok' : (tRatio ? 'gate-warn' : 'gate-na')}`),
    el('div', 'Barwa i rezonans (Centroid / Pasmo niskie)', 'wallet-title'),
    el('p', obj.spectralCentroidHz ? `Centroid widmowy: ${obj.spectralCentroidHz} Hz · Wsp. rezonansu piersiowego: ${tRatio ?? 'n/a'} (>1.0 = osadzony głos).` : 'Wymaga WAV/PCM16.', 'muted-text')
  );
  const tStabCard = el('div', '', 'gate-card');
  tStabCard.append(
    el('span', obj.pitchStabilityPct !== null && obj.pitchStabilityPct !== undefined ? `Stabilność F0: ${obj.pitchStabilityPct}% · skoki tempa: ${obj.paceSpikeCount ?? 0}` : 'Brak PCM', `gate-badge ${(obj.paceSpikeCount ?? 0) > 2 ? 'gate-warn' : 'gate-ok'}`),
    el('div', 'Stabilność tonu i tempa pod presją', 'wallet-title'),
    el('p', obj.pitchStabilityPct !== null && obj.pitchStabilityPct !== undefined ? `Ciągłość F0: ${obj.pitchStabilityPct}% · Gwałtowne przyspieszenia fraz (>=30%): ${obj.paceSpikeCount ?? 0}.` : 'Wymaga WAV/PCM16.', 'muted-text')
  );
  timbreGrid.append(tCentCard, tStabCard);
  const timbreChildren = [timbreGrid];
  if (subj.timbreSummary) {
    timbreChildren.push(el('div', `${subj.timbreScore ? `Ocena barwy (AI): ${subj.timbreScore}/5 · ` : ''}${subj.timbreSummary}`, obj.qualityGrade === 'poor' ? 'diag-box' : 'tip-box'));
  }
  body.append(cardSection('Barwa, rezonans i stabilność głosu', ...timbreChildren));

  // Zero-cost A/B Rehearsal Lab
  const recKey = data.activeRecordId || 'latest';
  const recSt = data.recordingStatus || {};
  const abBox = el('div', '', 'form-stack');
  const abConsentChk = el('input');
  abConsentChk.type = 'checkbox';
  abConsentChk.checked = sdSessionConsent;
  abConsentChk.onchange = () => changeRecordingConsent(abConsentChk.checked);
  const abConsentLbl = el('label', '', 'form-inline');
  abConsentLbl.append(abConsentChk, el('span', 'Zgoda na lokalne nagranie mikrofonem WASAPI (16 kHz WAV, $0.00, bez wysyłki do chmury)'));

  const abStatus = el('p', recSt.recording
    ? 'Nagrywanie próby B w toku… Wypowiedz poprawioną kwestię i kliknij Stop.'
    : (recSt.lastTrainingWavPath ? `Ostatnie nagranie treningowe gotowe do porównania A/B.` : 'Nagraj krótką poprawkę (20–40 s) według ćwiczenia poniżej i porównaj parametry przed/po.'), 'muted-text');

  const abBtns = el('div', '', 'btn-row');
  const startB = el('button', recSt.recording ? 'Nagrywanie aktywne…' : '1. Nagraj próbę B (mikrofon)', 'btn-accent');
  startB.disabled = Boolean(recSt.recording);
  const stopB = el('button', '■ Stop nagrania B');
  stopB.disabled = !recSt.recording;
  const cmpB = el('button', 'Zobacz pomiary próby', 'btn-accent');
  cmpB.disabled = Boolean(recSt.recording) || !recSt.lastTrainingWavPath;

  startB.onclick = async () => {
    sdSessionConsent = abConsentChk.checked;
    const res = await coachApi({
      action: 'stream_deck',
      streamDeckAction: 'start_training',
      profileId: $('profileSelect').value,
      recordingConsent: abConsentChk.checked,
      maxSeconds: 40
    });
    if (!res.ok) {
      showToast(`Wstrzymano nagranie: ${res.reason || 'zaznacz zgodę mikrofonu'}`);
      return;
    }
    showToast('Nagrywanie próby B rozpoczęte!');
    void loadView('voice_coach');
  };

  stopB.onclick = async () => {
    const res = await coachApi({
      action: 'stream_deck',
      streamDeckAction: 'stop_recording',
      profileId: $('profileSelect').value
    });
    if (res.ok) showToast('Zapisano próbę B — możesz uruchomić porównanie $0.00.');
    void loadView('voice_coach');
  };

  cmpB.onclick = async () => {
    cmpB.disabled = true;
    try {
      const res = await coachApi({
        action: 'analyze_ab_practice',
        profileId: $('profileSelect').value,
        recordId: data.activeRecordId || undefined
      });
      if (!res.ok) {
        showToast(`Nie można porównać: ${res.reason}`);
      } else {
        abPracticeByRecord.set(recKey, res);
        showToast('Porównanie A/B policzone lokalnie ($0.00).');
        void loadView('voice_coach');
      }
    } catch (err) {
      showToast(`Błąd A/B: ${err.message}`);
    } finally {
      cmpB.disabled = false;
    }
  };
  abBtns.append(startB, stopB, cmpB);
  abBox.append(abConsentLbl, abStatus, abBtns);

  const abSaved = abPracticeByRecord.get(recKey);
  if (abSaved && abSaved.practice && abSaved.comparison) {
    renderTakeResult(abBox,abSaved);
  }
  body.append(cardSection('Trening A/B — nagraj poprawkę i porównaj z oryginałem ($0.00)', abBox));

  if (subj.strengthToKeep || (subj.motorFixes || []).length) {
    const lessonWrap = el('div', '', 'form-stack');
    if (subj.strengthToKeep) {
      lessonWrap.append(el('div', `Mocna strona do utrzymania: ${subj.strengthToKeep}`, 'tip-box'));
    }
    for (const fx of (subj.motorFixes || [])) {
      const fxCard = el('div', '', 'rewrite-card');
      const fxHdr = el('div', '', 'bench-hdr');
      fxHdr.append(el('div', `Korekta motoryczno-oddechowa: ${fx.title}`, 'wallet-title'));
      const fxTryBtn = el('button', 'Przećwicz w A/B →', 'mini-btn btn-accent');
      fxTryBtn.onclick = () => launchAbTrainingFromReport({
        title: `Voice Drill: ${fx.title}`,
        prompt: fx.drill || fx.title,
        passCriteria: `Target cue: „${fx.targetCue || 'Pauza i stabilny wydech'}” · brak spadków dB na końcach fraz`,
        targetDurationSec: 30,
        referenceExcerpt: fx.targetCue || '',
        recordId: data.activeRecordId
      });
      fxHdr.append(fxTryBtn);
      fxCard.append(fxHdr);
      if (fx.rootCause) fxCard.append(el('div', `Przyczyna fizyczna/rytmiczna: ${fx.rootCause}`, 'diag-box'));
      if (fx.drill) fxCard.append(el('p', `Ćwiczenie (1 min): ${fx.drill}`));
      if (fx.targetCue) fxCard.append(el('div', `Kotwica przed odpowiedzią: „${fx.targetCue}”`, 'tip-box'));
      lessonWrap.append(fxCard);
    }
    body.append(cardSection('Lekcja trenera głosu — przyczyna i ćwiczenie', lessonWrap));
  }

  const notesWrap = el('div', '', 'form-stack');
  const notes = subj.notes || [];
  if (!notes.length) {
    notesWrap.append(el('p', 'Brak szczegółowych uwag audio.', 'muted-text'));
  } else {
    for (const note of notes) {
      const card = el('div', '', 'rewrite-card');
      const sec = parseTimestampSecFromText(note);
      const hdr = el('div', '', 'bench-hdr');
      hdr.append(el('span', note));
      if (data.localAudioAvailable && sec !== null) {
        const playBtn = el('button', `▶ Odsłuchaj ${fmtMs(sec * 1000)}`, 'mini-btn btn-accent');
        playBtn.onclick = () => playAtSeconds(sec);
        hdr.append(playBtn);
      }
      card.append(hdr);
      notesWrap.append(card);
    }
  }
  const hasVoiceObservation = [subj.dictionScore, subj.intonationScore, subj.sentenceEndingsQualityScore]
    .some(value => typeof value === 'number' && Number.isFinite(value)) || notes.length > 0;
  const confirmedOpenAiAudio = ['openai_astra', 'openai_astra_batch'].includes(data.latestReport?.analysisProvider)
    && hasVoiceObservation && data.latestReport?.audioCoverage?.confirmed===true;
  const audioModelId = typeof data.latestReport?.analysisModelId === 'string' ? data.latestReport.analysisModelId.trim() : '';
  const voiceSectionTitle = data.latestReport?.isSimulation
    ? 'Ocena emisji głosu - tryb podglądu lokalnego (bez oceny AI audio)'
    : confirmedOpenAiAudio ? `Ocena AI emisji głosu - OpenAI audio${audioModelId ? ` · ${audioModelId}` : ''} (skala 1-5)`
      : hasVoiceObservation ? 'Wstępne obserwacje · brak pełnego potwierdzenia audio' : 'Emisja głosu - brak potwierdzonej oceny audio';
  body.append(cardSection(voiceSectionTitle,
    el('p', `Dykcja: ${subj.dictionScore == null ? 'brak pomiaru' : `${subj.dictionScore}/5`} · Intonacja: ${subj.intonationScore == null ? 'brak pomiaru' : `${subj.intonationScore}/5`} · Energia końcówek: ${subj.sentenceEndingsQualityScore == null ? 'brak pomiaru' : `${subj.sentenceEndingsQualityScore}/5`}`),
    notesWrap,
    el('p', 'Oceny modelu są niepewne i wymagają sprawdzenia na nagraniu. Analiza nie stanowi diagnozy medycznej i nie ocenia akcentu narodowego.', 'muted-text')
  ));
}

function renderExecutiveCoach(data, body) {
  const ex = data.latestReport?.executiveCoach;
  if (!ex) {
    body.append(cardSection('Executive Coach', el('p', 'Brak raportu Executive.', 'muted-text')));
    return;
  }
  renderSimulationBanner(data.latestReport, body);
  buildAudioPlayerBar(data, body);

  const dims = ex.dimensions || {};
  const dimGrid = el('div', '', 'dim-list');
  for (const [key, label] of [
    ['clarity', 'Klarowność przekazu'],
    ['conciseness', 'Zwięzłość'],
    ['executivePresence', 'Executive Presence'],
    ['decisionCommunication', 'Komunikacja decyzji']
  ]) {
    const parsed = parseDim(dims[key]);
    const has = parsed.score !== null;
    const item = el('div', '', 'dim-item');
    const hdr = el('div', '', 'dim-hdr');
    hdr.append(el('span', label), el('strong', has ? `${parsed.score} / 5` : 'n/a'));
    const track = el('div', '', 'dim-track');
    const fill = el('div', '', 'dim-fill');
    fill.style.width = `${has ? Math.max(0, Math.min(100, (parsed.score / 5) * 100)) : 0}%`;
    track.append(fill);
    item.append(hdr, track);
    if (parsed.evidenceQuote) item.append(el('div', `„${parsed.evidenceQuote}”`, 'muted-text'));
    if (parsed.assessment) item.append(el('p', parsed.assessment, 'muted-text'));
    dimGrid.append(item);
  }

  const execHeaderChildren = [el('p', ex.summary || ''), dimGrid];
  const rm = ex.rhetoricMetrics || {};
  const perf = data.latestReport?.meetingPerformanceCoach || {};
  const exMeta = [];
  if (perf.blufLatencyAvgSec !== null && perf.blufLatencyAvgSec !== undefined) exMeta.push(`Czas do tezy · ${perf.blufLatencyAvgSec} s (${perf.blufSource==='aligned_words'?'wg czasów słów':'szacunek'})`);
  if (rm.talkSharePct !== null && rm.talkSharePct !== undefined) exMeta.push(`Udział w liczbie słów · ${rm.talkSharePct}%`);
  if (rm.hedgingPer100Words !== undefined) exMeta.push(`Zmiękczenia/100 słów: ${rm.hedgingPer100Words}`);
  if (exMeta.length) execHeaderChildren.push(el('p', exMeta.join(' · '), 'muted-text'));
  if (ex.dominantHabit?.name) {
    execHeaderChildren.push(el('div', `Główny nawyk do przepracowania${ex.dominantHabit.count ? ` (${ex.dominantHabit.count}x)` : ''}: ${ex.dominantHabit.name}${ex.dominantHabit.weeklyRule ? ` — Reguła: ${ex.dominantHabit.weeklyRule}` : ''}`, 'diag-box'));
  }
  body.append(cardSection(`Executive Presence (ocena ${ex.overallScore ?? 'n/a'}/5)`, ...execHeaderChildren));

  const rewrites = ex.rewrites || [];
  const frameworks = ['ALL', ...Array.from(new Set(rewrites.map(r => String(r.framework || 'BLUF').toUpperCase())))];
  const filterRow = el('div', '', 'filter-pills');
  for (const fw of frameworks) {
    const b = el('button', fw === 'ALL' ? `Wszystkie (${rewrites.length})` : fw, activeFrameworkFilter === fw ? 'active mini-btn' : 'mini-btn');
    b.onclick = () => {
      activeFrameworkFilter = fw;
      void loadView('executive_coach');
    };
    filterRow.append(b);
  }

  const rwContainer = el('div');
  const shown = activeFrameworkFilter === 'ALL'
    ? rewrites
    : rewrites.filter(r => String(r.framework || 'BLUF').toUpperCase() === activeFrameworkFilter);
  if (!shown.length) {
    rwContainer.append(el('p', 'Brak zweryfikowanych przepisanych cytatów w tym filtrze.', 'muted-text'));
  }
  shown.forEach((rw, idx) => {
    const card = el('div', '', 'rewrite-card');
    const tsLabel = fmtMs(rw.timestampMs);
    const hdr = el('div', '', 'bench-hdr');
    hdr.append(el('div', `#${idx + 1}${tsLabel ? ` · ${tsLabel}` : ''} · Technika: ${rw.framework || 'BLUF'}${rw.category ? ` · ${rw.category}` : ''}`, 'wallet-title'));
    const cardActions = el('div', '', 'btn-row');
    cardActions.style.marginTop = '0';
    if (data.localAudioAvailable && rw.timestampMs !== null && rw.timestampMs !== undefined) {
      const pBtn = el('button', `▶ ${tsLabel || '00:00'}`, 'mini-btn');
      pBtn.onclick = () => playAtSeconds(Math.round(rw.timestampMs / 1000));
      cardActions.append(pBtn);
    }
    const tryBtn = el('button', 'Przećwicz A/B', 'mini-btn');
    tryBtn.onclick = () => launchAbTrainingFromReport({
      title: `Rewrite A/B (${rw.framework || 'BLUF'})`,
      prompt: `Powiedz wersję Executive zamiast oryginału (${tsLabel || 'bez znacznika'})`,
      referenceExcerpt: rw.delivery?.improvedExecutiveVersion||rw.improvedExecutiveVersion,
      turnId:rw.turnId,hasA:Boolean(data.latestReport?.lesson?.moments?.find(m=>m.turnId===rw.turnId)?.metrics),
      passCriteria: 'Czas <= 25 s · zachowane liczby i terminy · start od tezy (BLUF)',
      targetDurationSec: 25,
      recordId: data.activeRecordId
    });
    cardActions.append(tryBtn);
    const sBtn = el('button', '+ Do ćwiczeń', 'mini-btn btn-accent');
    sBtn.onclick = () => addRewriteToSm2({
      category: 'client_simulation',
      prompt: `Powiedz w stylu ${rw.framework || 'BLUF'} zamiast: "${rw.originalUtterance}"`,
      referenceAnswer: rw.improvedExecutiveVersion,
      reportId: data.latestReport?.reportId
    });
    cardActions.append(sBtn);
    hdr.append(cardActions);

    const cols = el('div', '', 'rewrite-cols');
    const afterBox = el('div', '', 'quote-box after');
    afterBox.append(
      el('div', 'Wersja Executive (| pauza, pogrubienie = akcent):', 'wallet-title'),
      speechLine(rw.delivery?.improvedExecutiveVersion || rw.improvedExecutiveVersion)
    );
    cols.append(
      el('div', `Co powiedziałeś (verbatim):\n"${rw.originalUtterance}"`, 'quote-box before'),
      afterBox
    );
    card.append(hdr, cols);
    const diagText = rw.weaknessReason || rw.rationale;
    if (diagText) card.append(el('div', `Dlaczego to osłabia / uzasadnienie: ${diagText}`, 'diag-box'));
    if (rw.interlocutorEffect) card.append(el('p', `Co się stało potem w rozmowie: ${rw.interlocutorEffect}`, 'muted-text'));
    if (rw.directiveVersion || rw.collaborativeVersion) {
      const varCols = el('div', '', 'rewrite-cols');
      varCols.append(
        el('div', rw.directiveVersion ? `Wariant dyrektywny (Zarząd):\n"${rw.directiveVersion}"` : 'Wariant dyrektywny: n/a', 'quote-box'),
        el('div', rw.collaborativeVersion ? `Wariant partnerski (Klient):\n"${rw.collaborativeVersion}"` : 'Wariant partnerski: n/a', 'quote-box')
      );
      card.append(varCols);
    }
    if (rw.powerPhrase) card.append(el('div', `Kotwica przed spotkaniem (Power-Phrase): „${rw.powerPhrase}”`, 'tip-box'));
    rwContainer.append(card);
  });
  body.append(cardSection(`Konkretne przykłady z nagrania (${shown.length}/${rewrites.length})`, filterRow, rwContainer));
}

function renderEnglishCoach(data, body) {
  const en = data.latestReport?.englishCoach;
  if (!en || en.status !== 'evaluated') {
    body.append(cardSection('English Coach', el('p', 'W tym spotkaniu nie wykryto błędów anglojęzycznych lub nagranie było po polsku.', 'muted-text')));
    return;
  }
  for(const u of en.uncertain||[]) body.append(el('p','Sprawdź transkrypcję'+(u.timestampMs!=null?' ['+fmtMs(u.timestampMs)+']':'')+' · '+u.originalUtterance+' — pominięto w ocenie.','diag-box'));
  const items = en.items || [];
  const box = el('div');
  if (!items.length) box.append(el('p', en.noteNationalAccent || 'Brak wykrytych błędów językowych.', 'muted-text'));
  for (const it of items) {
    const card = el('div', '', 'rewrite-card');
    const hdr = el('div', '', 'bench-hdr');
    const ruleWrap = el('div');
    ruleWrap.append(el('span', it.grammarRule || 'Business English', 'wallet-title'));
    if (it.asrSuspect) ruleWrap.append(' ', el('span', 'Możliwy błąd ASR', 'gate-badge gate-warn'));
    hdr.append(ruleWrap);
    const sBtn = el('button', '+ Do ćwiczeń', 'mini-btn btn-accent');
    sBtn.onclick = () => addRewriteToSm2({
      category: 'english_grammar',
      prompt: it.drillExercise || `Popraw i powiedz w wersji Executive: "${it.originalUtterance}"`,
      referenceAnswer: it.executiveVersion || it.correctedVersion,
      reportId: data.latestReport?.reportId
    });
    if(!it.asrSuspect&&!it.incompleteSource)hdr.append(sBtn);
    card.append(
      hdr,
      el('div', `Oryginał: "${it.originalUtterance}"`, 'quote-box before'),
      el('p', `Poprawnie: ${it.correctedVersion}`),
      el('p', `Profesjonalnie: ${it.professionalVersion || 'do weryfikacji'}`),
      el('div', `Wersja Executive: "${it.executiveVersion || 'do weryfikacji'}"`, 'quote-box after'),
      el('div', `Reguła i powód: ${it.errorExplanation}`, 'diag-box'),
      el('p', `Ćwiczenie: ${it.drillExercise}`, 'muted-text')
    );
    if(it.incompleteSource)card.append(el('p','Brak pełnego wyjaśnienia. Przykład pominięto w automatycznych powtórkach.','diag-box'));
    else if(it.additionalExamples?.length)card.append(el('strong','Przykłady użycia'),bulletList(it.additionalExamples,''));
    box.append(card);
  }
  body.append(cardSection('English Coach (8-polowa poprawa · bez karania akcentu)', box));

  const pron = en.pronunciationProfile;
  if (pron && pron.status === 'evaluated') {
    const pronBox = el('div', '', 'form-stack');
    const meta = `Silnik: ${pron.providerUsed === 'azure_plus_local' ? 'Azure Pronunciation + L1 Phonetics' : 'Lokalny analizator fonetyczny PL->EN ($0.00)'}`;
    pronBox.append(el('p', meta, 'muted-text'));
    if (pron.azureScores) {
      pronBox.append(el('div', `Azure Pronunciation: Accuracy ${pron.azureScores.accuracyScore} · Fluency ${pron.azureScores.fluencyScore} · Prosody ${pron.azureScores.prosodyScore}`, 'tip-box'));
    }
    if (pron.paceHint) pronBox.append(el('div', pron.paceHint, 'diag-box'));
    for (const t of (pron.focusTargets || [])) {
      const card = el('div', '', 'rewrite-card');
      card.append(
        el('div', `${t.label} (${t.occurrences} wyst.)`, 'wallet-title'),
        el('p', `Słowa z nagrania: ${(t.sampleWords || []).join(', ')}`),
        el('div', t.tip, 'diag-box'),
        el('p', `Ćwiczenie: ${t.drill}`, 'muted-text')
      );
      pronBox.append(card);
    }
    if ((pron.stressWords || []).length) {
      pronBox.append(el('div', 'Akcent wyrazowy kluczowych słów C-level:', 'wallet-title'));
      pronBox.append(bulletList(pron.stressWords.map(w => `${w.word} -> ${w.guide}`), ''));
    }
    body.append(cardSection('Wymowa EN, akcent wyrazowy i pary minimalne', pronBox));
  }
}

function renderPolishCoach(data, body) {
  const pl = data.latestReport?.polishCoach;
  if (!pl || pl.status === 'not_applicable') {
    body.append(cardSection('Polish Coach', el('p', 'Brak oceny polszczyzny dla tego nagrania.', 'muted-text')));
    renderOrthophony(pl, body);
    renderArticulationDrills(data, body);
    return;
  }
  const kpis = el('div', '', 'kpi-grid');
  for (const [l, v] of [
    ['Ocena ogólna', `${pl.overallScore ?? 'n/a'} / 5`],
    ['Dykcja (tor)', pl.dictionScore !== null && pl.dictionScore !== undefined ? `${pl.dictionScore} / 5` : 'w Voice Coach (audio)'],
    ['Klarowność', `${pl.clarityScore ?? 'n/a'} / 5`],
    ['Korpomowa', `${pl.corpSpeakCount ?? 0} wykryć`]
  ]) {
    const c = el('div', '', 'kpi-card');
    c.append(el('div', l, 'wallet-title'), el('div', v, 'kpi-value'));
    kpis.append(c);
  }
  const obsBox = el('div', '', 'form-stack');
  if(pl.evidenceQuote)obsBox.append(el('p','Podstawa oceny · „'+pl.evidenceQuote+'”','quote-box'));
  for (const obs of (pl.observations || [])) {
    const card = el('div', '', 'rewrite-card');
    card.append(el('p', obs));
    obsBox.append(card);
  }
  body.append(cardSection('Polish Coach — retoryka i precyzja języka', kpis, obsBox));

  if ((pl.rewrites || []).length) {
    const rwList = el('div', '', 'form-stack');
    for (const rw of pl.rewrites) {
      const card = el('div', '', 'rewrite-card');
      const tsLabel = fmtMs(rw.timestampMs);
      const hdr = el('div', '', 'bench-hdr');
      hdr.append(el('div', `${tsLabel ? `[${tsLabel}] · ` : ''}Kategoria: ${rw.category || 'precyzja'}`, 'wallet-title'));
      if (data.localAudioAvailable && rw.timestampMs !== null && rw.timestampMs !== undefined) {
        const pb = el('button', `▶ ${tsLabel || '00:00'}`, 'mini-btn');
        pb.onclick = () => playAtSeconds(Math.round(rw.timestampMs / 1000));
        hdr.append(pb);
      }
      const cols = el('div', '', 'rewrite-cols');
      cols.append(
        el('div', `Oryginał PL:\n"${rw.originalUtterance}"`, 'quote-box before'),
        el('div', `Wersja zwięzła:\n"${rw.conciseVersion}"`, 'quote-box'),
      );
      card.append(hdr,cols);
      if(rw.professionalVersion)card.append(el('p','Profesjonalnie · '+rw.professionalVersion));
      if(rw.executiveVersion)card.append(el('div','Wersja Executive PL · '+rw.executiveVersion,'quote-box after'));
      if (rw.rationale) card.append(el('p', rw.rationale, 'muted-text'));
      rwList.append(card);
    }
    body.append(cardSection('Przepisania z wypowiedzi PL → Executive PL', rwList));
  }
  renderOrthophony(pl, body);
  renderArticulationDrills(data, body);
}

// FF-251: "Mapa głosu" — start-up voice diagnosis from 3 takes, recalibrated every 4 weeks.
let voiceWizardOpen = false;
const pressureQuestionByProfile = new Map();

function fmtHz(v) {
  return v === null || v === undefined ? 'n/a' : `${Math.round(Number(v))} Hz`;
}

function voiceMapSummary(baseline) {
  const m = baseline.map || {};
  const kpis = el('div', '', 'kpi-grid');
  for (const [lbl, val] of [
    ['Swobodna skala F0', `${fmtHz(m.pitchMinHz)} – ${fmtHz(m.pitchMaxHz)}`],
    ['Zakres', m.pitchRangeSemitones === null || m.pitchRangeSemitones === undefined ? 'n/a' : `${m.pitchRangeSemitones} półtonu`],
    ['Średnia / komfort', `${fmtHz(m.pitchMeanHz)} · ${fmtHz(m.pitchComfortLowHz)}–${fmtHz(m.pitchComfortHighHz)}`],
    ['Tempo', m.wpm === null || m.wpm === undefined ? 'n/a' : `${m.wpm} słów/min${m.pressureWpmShiftPct !== null && m.pressureWpmShiftPct !== undefined ? ` (presja ${m.pressureWpmShiftPct > 0 ? '+' : ''}${m.pressureWpmShiftPct}%)` : ''}`]
  ]) {
    const c = el('div', '', 'kpi-card');
    c.append(el('div', lbl, 'wallet-title'), el('div', String(val), 'kpi-value'));
    kpis.append(c);
  }
  const wrap = el('div', '', 'form-stack');
  wrap.append(kpis, el('div', 'Priorytety pracy', 'wallet-title'), bulletList((baseline.priorities || []).map(p => p.text), 'Brak priorytetów.'));
  return wrap;
}

function renderVoiceDiagnosis(data, body) {
  const vb = data.voiceBaseline;
  if (!vb) return;
  const profileId = $('profileSelect').value;
  const wrap = el('div', '', 'form-stack');
  if (vb.latest && !voiceWizardOpen) {
    const due = vb.recalibrationDue;
    wrap.append(
      el('p', `Mapa z ${String(vb.latest.createdAtUtc).slice(0, 10)} · rekalibracja ${due ? 'zalecana teraz' : `od ${String(vb.latest.recalibrateAfterUtc).slice(0, 10)}`}.`, due ? '' : 'muted-text'),
      voiceMapSummary(vb.latest)
    );
    const again = el('button', due ? 'Rekalibruj Mapę głosu (3 próby)' : 'Powtórz diagnozę', due ? 'btn-accent' : '');
    again.onclick = () => { voiceWizardOpen = true; void loadView(currentView); };
    wrap.append(again);
    body.append(cardSection('Mapa głosu (diagnoza startowa)', wrap));
    return;
  }

  wrap.append(el('p', 'Nagraj 3 krótkie próby. Wynik to Mapa głosu: Twoja swobodna skala F0, tempo i 3–5 priorytetów pracy. Bez zgody nic nie jest zapisywane.', 'muted-text'));
  const consentChk = el('input');
  consentChk.type = 'checkbox';
  consentChk.checked = sdSessionConsent;
  consentChk.onchange = () => changeRecordingConsent(consentChk.checked);
  const consentLbl = el('label', '', 'form-inline');
  consentLbl.append(consentChk, el('span', 'Zgoda na lokalne nagrania mikrofonem do diagnozy (wynik zapisany zaszyfrowany w tym profilu)'));
  wrap.append(consentLbl);

  const rec = data.recordingStatus || {};
  const pending = new Set(vb.pendingTrialIds || []);
  for (const t of vb.trials || []) {
    const card = el('div', '', 'rewrite-card');
    card.append(el('div', `${t.title}${pending.has(t.id) ? ' ✓' : ''}`, 'wallet-title'), el('p', t.instructions, 'muted-text'));
    if (t.text) card.append(el('div', t.text, 'quote-box'));
    if (t.questions) {
      const q = el('div', pressureQuestionByProfile.get(profileId) || 'Kliknij „Losuj pytanie” tuż przed nagraniem.', 'quote-box');
      const draw = el('button', 'Losuj pytanie');
      draw.onclick = () => {
        const pick = t.questions[Math.floor(Math.random() * t.questions.length)];
        pressureQuestionByProfile.set(profileId, pick);
        q.textContent = pick;
      };
      card.append(q, draw);
    }
    const row = el('div', '', 'btn-row');
    const start = el('button', rec.recording ? 'Nagrywanie…' : '● Nagraj', 'btn-accent');
    start.disabled = Boolean(rec.recording);
    start.onclick = async () => {
      if (!consentChk.checked) { showToast('Zaznacz zgodę na nagranie.'); return; }
      const res = await coachApi({ action: 'stream_deck', streamDeckAction: 'start_training', profileId, recordingConsent: true, maxSeconds: Number(t.targetSeconds || 60) + 30 });
      if (!res.ok) showToast(`Nie rozpoczęto nagrania: ${res.reason}`);
      void loadView(currentView);
    };
    const stop = el('button', '■ Stop');
    stop.disabled = !rec.recording;
    stop.onclick = async () => {
      await coachApi({ action: 'stream_deck', streamDeckAction: 'stop_recording', profileId });
      void loadView(currentView);
    };
    const analyze = el('button', 'Analizuj próbę');
    analyze.disabled = Boolean(rec.recording) || !rec.lastTrainingWavPath;
    analyze.onclick = async () => {
      const res = await coachApi({ action: 'analyze_voice_trial', profileId, trialId: t.id, recordingConsent: consentChk.checked });
      if (!res.ok) {
        showToast(res.reason === 'recording_consent_required' ? 'Brak zgody — diagnoza przerwana, nic nie zapisano.' : `Nie przeanalizowano: ${res.reason}`);
      } else {
        showToast(`${t.title}: ${fmtHz(res.trial.pitchMinHz)}–${fmtHz(res.trial.pitchMaxHz)}, ${res.trial.wpm ?? 'n/a'} słów/min`);
      }
      void loadView(currentView);
    };
    row.append(start, stop, analyze);
    card.append(row);
    wrap.append(card);
  }
  const save = el('button', 'Zapisz Mapę głosu', 'btn-accent');
  save.disabled = (vb.trials || []).some(t => !pending.has(t.id));
  save.onclick = async () => {
    const res = await coachApi({ action: 'save_voice_baseline', profileId, recordingConsent: consentChk.checked });
    if (!res.ok) { showToast(`Nie zapisano: ${res.reason}`); return; }
    voiceWizardOpen = false;
    showToast('Zapisano Mapę głosu (zaszyfrowaną w profilu).');
    void loadView(currentView);
  };
  const cancel = el('button', 'Anuluj diagnozę');
  cancel.onclick = async () => {
    await coachApi({ action: 'reset_voice_diagnosis', profileId });
    voiceWizardOpen = false;
    void loadView(currentView);
  };
  const row = el('div', '', 'btn-row');
  row.append(save, ...(vb.latest ? [cancel] : []));
  wrap.append(row);
  body.append(cardSection('Mapa głosu — diagnoza startowa (3 próby)', wrap));
}

// FF-252: guided voice warm-up (full 5-10 min / quick 3 min) + daily voice hygiene. Local only, $0.00.
let warmupMode = 'full';
let warmupStepIdx = 0;
const warmupDone = new Set();
let sssStartedAt = null;

function fmtMinutes(m) {
  const sec = Math.round(Number(m) * 60);
  return sec >= 60 ? `${Math.floor(sec / 60)} min${sec % 60 ? ` ${sec % 60} s` : ''}` : `${sec} s`;
}

function renderWarmupStepBody(step, vw, rec, wrap) {
  const profileId = $('profileSelect').value;
  const s = vw.summary || {};
  if (step.id === 'sss') {
    const clock = el('div', '0,0 s', 'kpi-value');
    const best = el('p', `Rekord: ${s.sssBestSec ?? '—'} s · ostatnio: ${s.sssLastSec ?? '—'} s`, 'muted-text');
    const toggle = el('button', '▶ Wydech „sss”', 'btn-accent');
    let timer = null;
    toggle.onclick = async () => {
      if (!sssStartedAt) {
        sssStartedAt = performance.now();
        setLabel(toggle, '■ Koniec wydechu');
        timer = setInterval(() => { clock.textContent = `${((performance.now() - sssStartedAt) / 1000).toFixed(1).replace('.', ',')} s`; }, 100);
        return;
      }
      clearInterval(timer);
      const seconds = (performance.now() - sssStartedAt) / 1000;
      sssStartedAt = null;
      setLabel(toggle, '▶ Wydech „sss”');
      const res = await coachApi({ action: 'save_sss_record', profileId, seconds });
      if (!res.ok) { showToast(res.reason === 'invalid_sss_seconds' ? 'Wydech poza zakresem 1–120 s — spróbuj ponownie.' : `Nie zapisano: ${res.reason}`); return; }
      showToast(res.isRecord ? `Nowy rekord wydechu: ${res.sssBestSec} s` : `Zapisano ${seconds.toFixed(1)} s (rekord ${res.sssBestSec} s)`);
      warmupDone.add('sss');
      void loadView(currentView);
    };
    wrap.append(clock, toggle, best);
    return;
  }
  if (step.id === 'hum') {
    const consentChk = el('input');
    consentChk.type = 'checkbox';
    consentChk.checked = sdSessionConsent;
    consentChk.onchange = () => changeRecordingConsent(consentChk.checked);
    const consentLbl = el('label', '', 'form-inline');
    consentLbl.append(consentChk, el('span', 'Zgoda na lokalne nagranie mruczanki (pomiar lokalny, bez wysyłki, $0.00)'));
    wrap.append(consentLbl);
    for (const syl of vw.humSyllables || []) {
      const last = s.latestHum?.[syl];
      const row = el('div', '', 'btn-row');
      const start = el('button', `● Nagraj „${syl}”`);
      start.disabled = Boolean(rec.recording);
      start.onclick = async () => {
        if (!consentChk.checked) { showToast('Zaznacz zgodę na nagranie.'); return; }
        const res = await coachApi({ action: 'stream_deck', streamDeckAction: 'start_training', profileId, recordingConsent: true, maxSeconds: 20 });
        if (!res.ok) showToast(`Nie rozpoczęto nagrania: ${res.reason}`);
        void loadView(currentView);
      };
      const stop = el('button', '■ Stop');
      stop.disabled = !rec.recording;
      stop.onclick = async () => {
        await coachApi({ action: 'stream_deck', streamDeckAction: 'stop_recording', profileId });
        void loadView(currentView);
      };
      const measure = el('button', `Zmierz rezonans „${syl}”`);
      measure.disabled = Boolean(rec.recording) || !rec.lastTrainingWavPath;
      measure.onclick = async () => {
        const res = await coachApi({ action: 'analyze_hum', profileId, syllable: syl, recordingConsent: consentChk.checked });
        if (!res.ok) {
          showToast(res.reason === 'hum_too_quiet' ? 'Nagranie za ciche — mrucz bliżej mikrofonu.' : `Nie zmierzono: ${res.reason}`);
          return;
        }
        const prev = res.previous?.warmthLowBandRatio;
        const delta = prev !== undefined && prev !== null ? ` (poprzednio ${(prev * 100).toFixed(0)}%)` : '';
        showToast(`„${syl}”: niskie pasmo ${(res.measurement.warmthLowBandRatio * 100).toFixed(0)}%${delta}`);
        warmupDone.add('hum');
        void loadView(currentView);
      };
      row.append(start, stop, measure);
      wrap.append(row, el('p', last ? `Ostatni pomiar „${syl}”: ${(last.warmthLowBandRatio * 100).toFixed(0)}% energii w paśmie 70–600 Hz · ${last.voicedSec ?? '?'} s dźwięku` : `Brak pomiaru „${syl}”.`, 'muted-text'));
    }
    return;
  }
  if (step.tongueTwisters) {
    for (const t of step.tongueTwisters) wrap.append(el('div', t, 'quote-box'));
  }
}

function renderVoiceWarmup(data, body) {
  const vw = data.voiceWarmup;
  if (!vw) return;
  const plan = warmupMode === 'quick' ? vw.quickPlan : vw.plan;
  const steps = plan.steps;
  warmupStepIdx = Math.min(Math.max(0, warmupStepIdx), steps.length - 1);
  const step = steps[warmupStepIdx];
  const rec = data.recordingStatus || {};
  const wrap = el('div', '', 'form-stack');

  const modes = el('div', '', 'btn-row');
  for (const [id, label] of [['full', `Pełna (${fmtMinutes(vw.plan.totalMinutes)})`], ['quick', `Szybka przed spotkaniem (${fmtMinutes(vw.quickPlan.totalMinutes)})`]]) {
    const b = el('button', label, warmupMode === id ? 'btn-accent' : '');
    b.onclick = () => { warmupMode = id; warmupStepIdx = 0; warmupDone.clear(); void loadView(currentView); };
    modes.append(b);
  }
  const bar = el('div', '', 'btn-row');
  steps.forEach((s, i) => {
    const b = el('button', `${s.step}. ${s.title}${warmupDone.has(s.id) ? ' ✓' : ''}`, i === warmupStepIdx ? 'btn-accent' : '');
    b.onclick = () => { warmupStepIdx = i; void loadView(currentView); };
    bar.append(b);
  });
  wrap.append(modes, bar, el('div', `Krok ${step.step}/${steps.length}: ${step.title} · ${fmtMinutes(step.minutes)}`, 'wallet-title'), bulletList(step.instructions, ''));
  renderWarmupStepBody(step, vw, rec, wrap);

  const nav = el('div', '', 'btn-row');
  const prev = el('button', '← Wstecz');
  prev.disabled = warmupStepIdx === 0;
  prev.onclick = () => { warmupStepIdx -= 1; void loadView(currentView); };
  nav.append(prev);
  if (warmupStepIdx < steps.length - 1) {
    const next = el('button', 'Dalej →');
    next.onclick = () => { warmupDone.add(step.id); warmupStepIdx += 1; void loadView(currentView); };
    nav.append(next);
  } else {
    const finish = el('button', 'Zakończ rozgrzewkę', 'btn-accent');
    finish.onclick = async () => {
      warmupDone.add(step.id);
      const res = await coachApi({ action: 'complete_voice_warmup', profileId: $('profileSelect').value, warmupMode, completedSteps: [...warmupDone] });
      showToast(res.ok ? `Rozgrzewka zapisana (${res.summary.sessionCount}. sesja).` : `Nie zapisano: ${res.reason}`);
      warmupStepIdx = 0;
      warmupDone.clear();
      void loadView(currentView);
    };
    nav.append(finish);
  }
  wrap.append(nav, el('p', 'Działa lokalnie, bez AI — koszt $0.00.', 'muted-text'));
  body.append(cardSection('Rozgrzewka głosu', wrap));

  const hyg = el('div', '', 'form-stack');
  hyg.append(el('div', `⚠ ${vw.phoniatricAlert}`, 'quote-box status-error'));
  const today = vw.summary?.hygieneToday?.checks || {};
  const boxes = {};
  for (const item of vw.hygieneChecklist || []) {
    const chk = el('input');
    chk.type = 'checkbox';
    chk.checked = Boolean(today[item.id]);
    boxes[item.id] = chk;
    const lbl = el('label', '', 'form-inline');
    lbl.append(chk, el('span', item.label));
    hyg.append(lbl);
  }
  const save = el('button', 'Zapisz dzisiejszą checklistę');
  save.onclick = async () => {
    const checks = Object.fromEntries(Object.entries(boxes).map(([k, c]) => [k, c.checked]));
    const res = await coachApi({ action: 'save_voice_hygiene', profileId: $('profileSelect').value, checks });
    showToast(res.ok ? `Zapisano. Seria dni (min. 3 nawyki): ${res.summary.hygieneStreakDays}` : `Nie zapisano: ${res.reason}`);
  };
  hyg.append(save, el('p', `Seria dni z higieną głosu: ${vw.summary?.hygieneStreakDays ?? 0}`, 'muted-text'));
  body.append(cardSection('Higiena głosu', hyg));
}

function renderTrainingCenter(data, body) {
  if(!pendingTrainingScenario){
    const box=el('div','','form-stack');
    box.append(el('p','Wybierz sytuację, odpowiedz przez 20–40 s, przećwicz i powtórz tę samą odpowiedź. Po dwóch nagraniach możesz poprosić Astrę o porównanie i kolejne pytanie.'));
    const actions=el('div','','btn-row');
    for(const [scenario,title,prompt] of situations){
      const b=el('button',title,'mini-btn');
      b.onclick=()=>launchAbTrainingFromReport({title,scenario,prompt,passCriteria:'20–40 s, jedna konkretna odpowiedź i następny krok.'});
      actions.append(b);
    }
    box.append(actions);body.append(cardSection('Rozmowy z klientem i zarządem',box));
  }
  renderVoiceDiagnosis(data, body);
  renderVoiceWarmup(data, body);
  if (pendingTrainingScenario) {
    const sc = pendingTrainingScenario;
    const scBox = el('div', '', 'form-stack');
    scBox.classList.add("practice-scenario");
    scBox.append(
      el('div', `Aktywny scenariusz A/B · cel czasu: ${sc.targetDurationSec} s`, 'wallet-title'),
      el('p', sc.prompt)
    );
    if(sc.referenceExcerpt) scBox.append(speechLine(sc.referenceExcerpt));
    if (sc.passCriteria) scBox.append(el('div', `Kryteria zaliczenia A/B: ${sc.passCriteria}`, 'tip-box'));
    const recSt = data.recordingStatus || {};
    if(sc.lastResult) {
      renderTakeResult(scBox,sc.lastResult);
      if(!recSt.recording)renderPairCoach(scBox,sc);
      if(!sc.lastResult.pairId&&sc.hasA&&!sc.usePracticeA)scBox.append(el('p','Do odsłuchu obu prób przez AI nagraj nową parę A i B.','muted-text'));
    }
    const transcriptB=el('textarea');
    transcriptB.rows=2;
    transcriptB.value=sc.transcriptB||'';
    transcriptB.oninput=()=>{sc.transcriptB=transcriptB.value;};
    transcriptB.placeholder='Opcjonalnie wpisz dokładny tekst nagranej próby, aby obliczyć WPM i zmiękczenia.';
    transcriptB.setAttribute('aria-label','Transkrypcja nagranej próby');
    const timings=el('input');timings.type='file';timings.accept='.json';timings.setAttribute('aria-label','Czasy słów próby');
    scBox.append(transcriptB);
    if(recSt.recording)scBox.append(el('p','Opcjonalnie dodaj czasy słów tej próby (JSON z text, startMs i endMs). Czas od początku próby.','muted-text'),timings);
    const scConsentChk = el('input');
    scConsentChk.type = 'checkbox';
    scConsentChk.checked = sdSessionConsent;
    scConsentChk.onchange = () => changeRecordingConsent(scConsentChk.checked);
    const scConsentLbl = el('label', '', 'form-inline');
    scConsentLbl.append(scConsentChk, el('span', 'Zgoda na nagranie mikrofonu WASAPI (16 kHz WAV, $0.00 lokalnie)'));
    const confirmTake=el('input'); confirmTake.type='checkbox';
    confirmTake.checked=Boolean(sc.confirmed);
    confirmTake.onchange=()=>{sc.confirmed=confirmTake.checked;};
    const isMeetingVsDrill = Boolean(sc.fromMeetingClip && sc.hasA && !sc.usePracticeA);
    const pairLabel=el('label','','form-inline');
    pairLabel.append(confirmTake,el('span',isMeetingVsDrill?'Ta sama treść co we fragmencie spotkania (porównanie orientacyjne A→B)':'Ta sama treść i tor nagrania co w A'));
    if(sc.hasA) {
      scBox.append(pairLabel);
      if(!recSt.recording){
        const fresh=el('button','Nagraj nową parę A i B','mini-btn');
        fresh.onclick=()=>{sc.hasA=false;sc.usePracticeA=false;sc.feedback=null;sc.lastResult=null;sc.confirmed=false;void loadView('training_center');};
        scBox.append(fresh);
      }
    } else scBox.append(el('p','Brak porównywalnego fragmentu. Nagraj najpierw A, potem B.','muted-text'));
    const actRow = el('div', '', 'btn-row');
    const startBtn = el('button', recSt.recording ? 'Nagrywanie w toku…' : `Nagraj próbę A/B (${sc.targetDurationSec} s)`, 'btn-primary');
    if(!recSt.recording) startBtn.textContent='Nagraj próbę '+(sc.hasA?'B':'A')+' · 20–40 s';
    startBtn.disabled = Boolean(recSt.recording);
    startBtn.onclick = async () => {
      sdSessionConsent = scConsentChk.checked;
      const r = await coachApi({
        action: 'stream_deck',
        streamDeckAction: 'start_training',
        profileId: $('profileSelect').value,
        recordingConsent: scConsentChk.checked,
        maxSeconds: 40
      });
      if (r.ok) showToast('Nagrywanie próby A/B uruchomione!');
      else showToast(`Wstrzymano: ${r.reason || 'zaznacz zgodę w Settings'}`);
      void loadView('training_center');
    };
    const stopBtn = el('button', '■ Stop i porównaj ($0.00)');
    stopBtn.disabled = !recSt.recording;
    stopBtn.onclick = async () => {
      const stopped = await coachApi({ action: 'stream_deck', streamDeckAction: 'stop_recording', profileId: $('profileSelect').value });
      if (!stopped.ok || !stopped.exists) {
        showToast('Nie udało się zapisać nagrania. Spróbuj ponownie.');
        return;
      }
      if(sc.profileId!==$('profileSelect').value) return;
      let wordTimes=null;
      if(timings.files?.length){
        try{
          const file=timings.files[0];
          if(file.size>150000)throw Error();
          const rows=JSON.parse(await file.text());
          if(!Array.isArray(rows)||!rows.length||rows.length>1000)throw Error();
          wordTimes=rows.map(({text,startMs,endMs})=>({text,startMs,endMs}));
        }catch{showToast('Nieprawidłowy plik czasów. Pomijam czasy słów.');}
      }
      if(sc!==pendingTrainingScenario||sc.profileId!==$('profileSelect').value)return;
      const cmp = await coachApi({ action:'analyze_ab_practice',profileId:sc.profileId,recordId:sc.recordId,wordTimes,
        turnId:sc.turnId,transcriptText:transcriptB.value.trim(),newPair:!sc.hasA,usePracticeA:sc.usePracticeA,
        sameContent:confirmTake.checked,sameSetup:!isMeetingVsDrill && confirmTake.checked,
        mode:isMeetingVsDrill?'meeting_vs_drill':'strict' });
      if(sc.profileId!==$('profileSelect').value) return;
      if(cmp.savedA){sc.hasA=true;sc.usePracticeA=true;showToast('Zapisano A. Nagraj tę samą wypowiedź po ćwiczeniu.');void loadView('training_center');return;}
      sc.confirmed=false;
      if(cmp.ok){sc.lastResult=cmp;sc.feedback=null;}
      else showToast('Nie udało się obliczyć pomiarów.');
      if (cmp.ok) {
        abPracticeByRecord.set(sc.recordId || 'latest', cmp);
        if (sc.cardId) {
          const checked = await coachApi({ action: 'evaluate_training_card', profileId: $('profileSelect').value, cardId: sc.cardId,transcriptText:transcriptB.value.trim(),wordTimes });
          const status = checked.evaluation?.status;
          showToast(status === 'failed' ? 'Nie spełniono sprawdzonego kryterium. Część pomiarów może być niedostępna.' :
            status === 'passed' ? 'Sprawdzone kryteria spełnione.' : 'Nie oceniono całości: brakuje wiarygodnych danych lub obsługiwanych kryteriów.');
        } else showToast(cmp.matched?.status==='comparable'?'Porównanie gotowe.':'Sprawdź jakość i warunki obu prób.');
      }
      void loadView('training_center');
    };
    const clrBtn = el('button', 'Zamknij scenariusz', 'mini-btn');
    clrBtn.onclick = () => { pendingTrainingScenario = null; void loadView('training_center'); };
    actRow.append(startBtn, stopBtn, clrBtn);
    scBox.append(scConsentLbl, actRow);
    body.append(cardSection(`Warsztat A/B: ${sc.title}`, scBox));
  }

  const due = data.duePlan || { dueTotalCount: 0, selectedMinutes: 0, exercises: [] };
  const wrap = el('div');
  wrap.append(el('p', `Zaplanowane na dziś: ${due.exercises.length} z ${due.dueTotalCount} zaległych ćwiczeń (${due.selectedMinutes} min).`, 'muted-text'));
  if (!due.exercises.length) {
    wrap.append(el('p', 'Wszystkie dzisiejsze ćwiczenia wykonane!'));
  }
  for (const ex of due.exercises) {
    const card = el('div', '', 'rewrite-card');
    const sourceTxt = ex.sourceReportId ? ` · źródło: ${ex.sourceReportId}` : '';
    card.append(
      el('div', `${ex.category} · ${ex.estimatedMinutes} min · interwał: ${ex.intervalDays || 0} d${sourceTxt}`, 'wallet-title'),
      el('p', ex.prompt)
    );
    if (ex.passCriteria) card.append(el('div', `Kryterium zaliczenia: ${ex.passCriteria}`, 'tip-box'));
    if (ex.referenceAnswer) card.append(el('div', `Wzorzec docelowy: ${ex.referenceAnswer}`, 'quote-box after'));
    const btnRow = el('div', '', 'btn-row');
    const drillBtn = el('button', 'Przećwicz A/B', 'mini-btn');
    drillBtn.onclick = () => launchAbTrainingFromReport({
      title: `Ćwiczenie (${ex.category})`,
      prompt: ex.prompt,
      referenceExcerpt: ex.referenceExcerpt || ex.referenceAnswer || '',
      passCriteria: ex.passCriteria || '',
      targetDurationSec: ex.targetDurationSec || 35,
      cardId: ex.cardId,
      recordId: data.activeRecordId
    });
    btnRow.append(drillBtn);
    for (const [label, q] of [['Powtórz (1)', 1], ['Trudne (3)', 3], ['Dobrze (4)', 4], ['Łatwo (5)', 5]]) {
      const b = el('button', label, q >= 4 ? 'btn-accent' : '');
      b.onclick = async () => {
        await coachApi({ action: 'review_training_card', profileId: $('profileSelect').value, cardId: ex.cardId, quality: q });
        showToast(`Zapisano ocenę ćwiczenia (${q}/5).`);
        void loadView(currentView);
      };
      btnRow.append(b);
    }
    card.append(btnRow);
    wrap.append(card);
  }
  body.append(cardSection('Codzienny plan treningowy (5–15 min)', wrap));
  renderArticulationDrills(data, body);
}

// FF-254: Polish orthophony findings + articulation drill base with A/B takes and local playback.
let drillGroupFilter = 'recommended';
const HABIT_LABELS = {
  normative_forms: 'formy normatywne',
  numerals: 'liczebniki',
  buzzwords: 'słowa-wytrychy',
  clusters: 'zbitki spółgłoskowe',
  endings: 'końcówki i nosówki',
  sibilant_series: 'szeregi s/sz/ś',
  series_hissing: 'szereg s/z/c',
  series_hushing: 'szereg sz/ż/cz',
  series_soft: 'szereg ś/ź/ć'
};

function renderOrthophony(pl, body) {
  const o = pl?.orthophony;
  if (!o || o.status !== 'evaluated') return;
  const box = el('div', '', 'form-stack');
  box.append(el('p', `Zakres: ${o.scope === 'user_turns' ? 'Twoje wypowiedzi' : 'cała transkrypcja (nie rozpoznano mówcy)'} · reguły lokalne, $0.00.`, 'muted-text'));
  box.append(el('p', 'Sugestie form językowych pochodzą z transkrypcji i mogą wynikać z błędu rozpoznawania mowy. Wymowę sprawdź w nagraniu.', 'muted-text'));
  if (!o.findings.length) box.append(el('p', 'Nie wykryto form językowych wymagających sprawdzenia w transkrypcji.', 'muted-text'));
  for (const f of o.findings) {
    const card = el('div', '', 'rewrite-card');
    card.append(
      el('div', `${f.label} · ${f.category}${f.timestampMs !== null && f.timestampMs !== undefined ? ` · ${fmtMs(f.timestampMs)}` : ''}`, 'wallet-title'),
      el('div', f.originalUtterance, 'quote-box before'),
      el('div', f.correctedUtterance, 'quote-box after'),
      el('p', f.rule, 'muted-text')
    );
    box.append(card);
  }
  if (o.buzzwords.length) {
    box.append(el('div', 'Słowa-wytrychy (nawyk ≥ 2 razy)', 'wallet-title'),
      bulletList(o.buzzwords.map(b => `„${b.word}” × ${b.count} — np. ${b.originalUtterance}. ${b.suggestion}`), ''));
  }
  const ac = o.acoustic || {};
  const acBox = el('div', '', 'rewrite-card');
  acBox.append(el('div', 'Błędy słyszalne tylko w audio (końcówki, nosówki, szeregi s/sz/ś)', 'wallet-title'));
  if (ac.status === 'no_acoustic_data') {
    acBox.append(el('div', ac.label, 'quote-box status-error'), el('p', ac.note || '', 'muted-text'));
  } else {
    acBox.append(el('p', ac.label || '', 'muted-text'));
    acBox.append(bulletList((ac.items || []).map(i => `${i.category}: „${i.word}”${i.note ? ` — ${i.note}` : ''} [${i.confidence === 'phonetic_comparison' ? 'porównanie fonetyczne' : 'obserwacja AI'}]`), 'Brak obserwacji audio.'));
  }
  box.append(acBox);
  if (o.hotspots?.length) {
    box.append(el('p', `Trudne słowa z Twojej wypowiedzi do ćwiczenia (wskazówka z tekstu, nie błąd): ${o.hotspots.map(h => h.word).join(', ')}`, 'muted-text'));
  }
  body.append(cardSection('Formy językowe z transkrypcji i obserwacje audio', box));
}

function renderArticulationDrills(data, body) {
  const a = data.articulation;
  if (!a) return;
  const profileId = $('profileSelect').value;
  const rec = data.recordingStatus || {};
  const wrap = el('div', '', 'form-stack');
  wrap.append(el('p', a.recommendedFromReport
    ? `Dobrane do wykrytych nawyków: ${a.habits.map(h => HABIT_LABELS[h] || h).join(', ') || '—'}.`
    : 'Brak raportu z nawykami — pokazujemy zestaw startowy (szeregi s/sz/ś, zbitki, liczby).', 'muted-text'));
  const filters = el('div', '', 'btn-row');
  for (const [id, label] of [['recommended', 'Polecane'], ['gymnastics', 'Gimnastyka aparatu mowy'], ['twister', 'Łamańce'], ['all', `Wszystkie (${a.exercises.length})`]]) {
    const b = el('button', label, drillGroupFilter === id ? 'btn-accent' : '');
    b.onclick = () => { drillGroupFilter = id; void loadView(currentView); };
    filters.append(b);
  }
  wrap.append(filters);
  const list = drillGroupFilter === 'recommended'
    ? a.recommendedDrillIds.map(id => a.exercises.find(e => e.id === id)).filter(Boolean)
    : a.exercises.filter(e => drillGroupFilter === 'all' || e.group === drillGroupFilter);

  const consentChk = el('input');
  consentChk.type = 'checkbox';
  consentChk.checked = sdSessionConsent;
  consentChk.onchange = () => changeRecordingConsent(consentChk.checked);
  const consentLbl = el('label', '', 'form-inline');
  consentLbl.append(consentChk, el('span', 'Zgoda na lokalne nagrania prób A/B (bez wysyłki, $0.00)'));
  wrap.append(consentLbl);

  for (const ex of list) {
    const card = el('div', '', 'rewrite-card');
    card.append(el('div', `${ex.title} · ${ex.area} · ${ex.minutes} min`, 'wallet-title'), el('p', ex.instructions));
    if (ex.text) card.append(el('div', ex.text, 'quote-box'));
    if (ex.group === 'twister') {
      const row = el('div', '', 'btn-row');
      const recBtn = el('button', rec.recording ? 'Nagrywanie…' : '● Nagraj próbę');
      recBtn.disabled = Boolean(rec.recording);
      recBtn.onclick = async () => {
        if (!consentChk.checked) { showToast('Zaznacz zgodę na nagranie.'); return; }
        const res = await coachApi({ action: 'stream_deck', streamDeckAction: 'start_training', profileId, recordingConsent: true, maxSeconds: 60 });
        if (!res.ok) showToast(`Nie rozpoczęto nagrania: ${res.reason}`);
        void loadView(currentView);
      };
      const stopBtn = el('button', '■ Stop');
      stopBtn.disabled = !rec.recording;
      stopBtn.onclick = async () => {
        await coachApi({ action: 'stream_deck', streamDeckAction: 'stop_recording', profileId });
        void loadView(currentView);
      };
      row.append(recBtn, stopBtn);
      for (const take of ['A', 'B']) {
        const keep = el('button', `Zachowaj jako ${take}`);
        keep.disabled = Boolean(rec.recording) || !rec.lastTrainingWavPath;
        keep.onclick = async () => {
          const res = await coachApi({ action: 'save_drill_take', profileId, drillId: ex.id, take });
          showToast(res.ok ? `Zapisano próbę ${take}.` : `Nie zapisano: ${res.reason}`);
          void loadView(currentView);
        };
        row.append(keep);
      }
      card.append(row);
      const t = a.takes && a.takes.drillId === ex.id ? a.takes : null;
      if (t) {
        const player = el('div', '', 'btn-row');
        for (const take of ['A', 'B']) {
          if (!t[`has${take}`]) continue;
          player.append(takePlayer(`/coach-audio?${new URLSearchParams({ t: token, drillTake: take, profileId }).toString()}`, `Odsłuch ${take}`));
        }
        card.append(player);
        if (t.hasA && t.hasB) {
          const cmp = el('button', 'Porównaj A/B ($0.00)', 'btn-accent');
          const out = el('div', '', 'muted-text');
          cmp.onclick = async () => {
            const res = await coachApi({ action: 'compare_drill_takes', profileId });
            if (!res.ok) { showToast(`Nie porównano: ${res.reason}`); return; }
            const fmt = m => `tempo ${m.syllableRateHz ?? 'n/a'} syl/s · krótkie pauzy (300–650 ms): ${m.hesitationCount} · gasnące końcówki: ${m.endingFadeCount} · jakość: ${m.qualityGrade || 'n/a'}`;
            out.textContent = `A: ${fmt(res.before)} | B: ${fmt(res.after)}`;
          };
          card.append(cmp, out);
        }
      }
    }
    wrap.append(card);
  }
  body.append(cardSection('Ćwiczenia dykcyjne i artykulacyjne', wrap));
}

function buildProgressTrendCanvas(series = []) {
  const wrap = el('div', '', 'rewrite-card');
  if (!Array.isArray(series) || series.length < 2) {
    wrap.append(el('p', 'Wykres trendu pojawi się po przeanalizowaniu co najmniej 2 spotkań w tym profilu.', 'muted-text'));
    return wrap;
  }
  wrap.append(el('p', 'Trendy spotkań: fioletowa = Ocena Executive (1–5) · zielona = Tempo mowy (WPM) · pomarańczowe słupki = błędy EN', 'muted-text'));
  const canvas = document.createElement('canvas');
  canvas.width = 760;
  canvas.height = 190;
  canvas.style.width = '100%';
  canvas.style.height = '190px';
  canvas.style.display = 'block';
  canvas.style.borderRadius = '8px';
  canvas.style.background = '#131420';
  canvas.setAttribute('aria-label', 'Wykres trendów komunikacji Executive, WPM oraz błędów EN');

  const ctx = canvas.getContext('2d');
  if (ctx) {
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(198,169,255,0.12)';
    ctx.lineWidth = 1;
    for (let g = 1; g < 5; g += 1) {
      const y = Math.round((h / 5) * g);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
    const padX = 24;
    const spanX = w - padX * 2;
    const xAt = idx => padX + (idx / Math.max(1, series.length - 1)) * spanX;

    // 1. EN error bars
    for (let i = 0; i < series.length; i += 1) {
      const enCnt = Number(series[i].englishErrorCount || 0);
      if (enCnt <= 0) continue;
      const bh = Math.min(h * 0.45, (enCnt / 8) * (h * 0.45));
      ctx.fillStyle = 'rgba(251, 191, 36, 0.25)';
      ctx.fillRect(xAt(i) - 6, h - bh, 12, bh);
    }

    // 2. Pace WPM curve (80-220 mapped across height)
    ctx.beginPath();
    let startedWpm = false;
    for (let i = 0; i < series.length; i += 1) {
      const wpm = series[i].paceWpm;
      if (wpm === null || wpm === undefined) { startedWpm = false; continue; }
      const norm = Math.max(0, Math.min(1, (Number(wpm) - 80) / 140));
      const y = h - 14 - norm * (h - 28);
      if (!startedWpm) { ctx.moveTo(xAt(i), y); startedWpm = true; }
      else ctx.lineTo(xAt(i), y);
    }
    ctx.strokeStyle = '#4ade80';
    ctx.lineWidth = 2;
    ctx.stroke();

    // 3. Executive Score 1-5 curve + dots
    ctx.beginPath();
    let startedEx = false;
    for (let i = 0; i < series.length; i += 1) {
      const sc = series[i].executiveScore;
      if (sc === null || sc === undefined) { startedEx = false; continue; }
      const norm = Math.max(0, Math.min(1, (Number(sc) - 1) / 4));
      const y = h - 14 - norm * (h - 28);
      if (!startedEx) { ctx.moveTo(xAt(i), y); startedEx = true; }
      else ctx.lineTo(xAt(i), y);
    }
    ctx.strokeStyle = '#c6a9ff';
    ctx.lineWidth = 2.6;
    ctx.stroke();

    for (let i = 0; i < series.length; i += 1) {
      const sc = series[i].executiveScore;
      if (sc === null || sc === undefined) continue;
      const norm = Math.max(0, Math.min(1, (Number(sc) - 1) / 4));
      const y = h - 14 - norm * (h - 28);
      ctx.fillStyle = '#c6a9ff';
      ctx.beginPath();
      ctx.arc(xAt(i), y, 3.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  wrap.append(canvas);
  return wrap;
}

function renderProgress(data, body) {
  const p = data.progress || {};
  const kpis = el('div', '', 'kpi-grid');
  const enDeltaTxt = p.englishErrorTrendDelta !== null && p.englishErrorTrendDelta !== undefined
    ? ` · Błędy EN: ${p.englishErrorTrendDelta >= 0 ? '+' : ''}${p.englishErrorTrendDelta}`
    : '';
  for (const [lbl, val] of [
    ['Średnia tygodniowa', p.weeklyAvgExecutiveScore ?? 'n/a'],
    ['Średnia miesięczna', p.monthlyAvgExecutiveScore ?? 'n/a'],
    ['Zmiana trendu', (p.executiveTrendDelta !== null && p.executiveTrendDelta !== undefined ? `${p.executiveTrendDelta >= 0 ? '+' : ''}${p.executiveTrendDelta}` : 'min. 2 raporty') + enDeltaTxt],
    ['Szac. koszt strat', `${p.estimatedTotalWasteCostPln ?? '—'} PLN`]
  ]) {
    const c = el('div', '', 'kpi-card');
    c.append(el('div', lbl, 'wallet-title'), el('div', String(val), 'kpi-value'));
    kpis.append(c);
  }
  body.append(cardSection('Postępy w czasie (izolowane per profil)', kpis, buildProgressTrendCanvas(p.series || [])));

  const vb = data.voiceBaseline;
  if (vb?.latest) {
    const box = el('div', '', 'form-stack');
    const cmp = vb.comparison;
    if (cmp) {
      const sign = v => (v === null || v === undefined ? 'n/a' : `${v > 0 ? '+' : ''}${v}`);
      box.append(
        el('p', `Rekalibracja po ${cmp.daysBetween} dniach (${String(cmp.previousCreatedAtUtc).slice(0, 10)} → ${String(cmp.latestCreatedAtUtc).slice(0, 10)}).`, 'muted-text'),
        bulletList([
          `Zakres F0: ${sign(cmp.deltas.pitchRangeSemitones)} półtonu (min ${sign(cmp.deltas.pitchMinHz)} Hz, max ${sign(cmp.deltas.pitchMaxHz)} Hz)`,
          `Modulacja (F0 stdDev): ${sign(cmp.deltas.pitchStdDevHz)} Hz`,
          `Tempo: ${sign(cmp.deltas.wpm)} słów/min · zmiana pod presją: ${sign(cmp.deltas.pressureWpmShiftPct)} pp`,
          `Zamknięte priorytety: ${cmp.resolvedPriorities.length ? cmp.resolvedPriorities.join(', ') : 'brak'}`
        ], '')
      );
    } else {
      box.append(el('p', 'Porównanie pojawi się po pierwszej rekalibracji (co 4 tygodnie).', 'muted-text'));
    }
    box.append(voiceMapSummary(vb.latest));
    body.append(cardSection('Mapa głosu — porównanie rekalibracji', box));
  }

  const bms = Array.isArray(data.benchmarks) ? [...data.benchmarks].reverse() : [];
  if (bms.length) {
    const tbl = el('table', '', 'data-table');
    const thead = el('thead');
    const hr = el('tr');
    for (const h of ['Data', 'Obszar', 'Przed', 'Po', 'Delta', 'Uwagi']) hr.append(el('th', h));
    thead.append(hr);
    const tbody = el('tbody');
    for (const b of bms.slice(0, 15)) {
      const tr = el('tr');
      const d = Number(b.delta ?? (b.postScore - b.preScore));
      tr.append(
        el('td', String(b.recordedAtUtc || '').slice(0, 16).replace('T', ' ')),
        el('td', b.skillArea || 'Voice A/B'),
        el('td', String(b.preScore ?? 'n/a')),
        el('td', String(b.postScore ?? 'n/a')),
        el('td', `${d > 0 ? '+' : ''}${d.toFixed(2)}`),
        el('td', b.notes || '')
      );
      tbody.append(tr);
    }
    tbl.append(thead, tbody);
    body.append(cardSection('Historia porównań treningowych A/B (przed vs po)', tbl));
  }

  body.append(cardSection('Najczęstsze reguły Business English wymagające korekty',
    bulletList((p.recurringEnglishRules || []).map(x => `${x.rule} (${x.count}x)`), 'Brak powtarzających się błędów EN.')
  ));
  body.append(cardSection('Najczęstsze obszary rozwojowe',
    bulletList((p.recurringImprovements || []).map(x => `${x.area} (${x.count}x)`), 'Brak powtarzających się wzorców.')
  ));
}

function renderAudioLibrary(data, body) {
  const queueCard = buildPostMeetingQueueSection(data);
  if (queueCard) body.append(queueCard);
  // 1. Fireflies Pro + Google Drive Cloud Session Catalog
  const ffWrap = el('div', '', 'form-stack');
  const topBar = el('div', '', 'btn-row');
  const fetchBtn = el('button', 'Pobierz ostatnie spotkania (Fireflies + Drive MP3)', 'btn-accent');
  const onlyNewChk = el('input'); onlyNewChk.type = 'checkbox'; onlyNewChk.checked = false;
  const onlyNewLbl = el('label', '', 'form-inline'); onlyNewLbl.append(onlyNewChk, el('span', 'Tylko nowe (bez raportu w tym profilu)'));
  topBar.append(fetchBtn, onlyNewLbl);

  const ffStatus = el('div', 'Kliknij powyżej, aby wczytać metadane i porównać z Twoimi raportami Vault.', 'muted-text');
  const sessionList = el('div', '', 'form-stack');
  let cachedSessions = [];

  let pickedSession = null;
  const spkPicker = el('select');
  const modePicker = el('select');
  for (const [val, txt] of [['auto', 'Automatycznie (MP3+Tekst jeśli dostępne, inaczej tekst)'], ['audio_required','Wymagaj audio · wstrzymaj przy braku nagrania'], ['text_only', 'Tylko tekst (gpt-6.1-terra, najtańsze)']]) {
    const o = el('option', txt); o.value = val; modePicker.append(o);
  }
  const ffOptions=reviewOptions(data.azureConfigured);
  const ffLang=el('select');
  for(const [code,name] of [['pl','Polski'],['en','Angielski']]){
    const option=el('option',name);option.value=code;ffLang.append(option);
  }
  const ffLanguage=el('label','Język nagrania z Fireflies');ffLanguage.append(ffLang);
  modePicker.addEventListener('change',()=>{
    ffOptions.panel.hidden=modePicker.value==='text_only';
    ffOptions.azure.checked=false;
  });
  for(const field of [spkPicker,ffLang])field.addEventListener('input',()=>{ffOptions.azure.checked=false;});
  const ffExecPicker = el('select');
  for (const [val, txt] of [['sync', 'Szybko (Sync — wynik od razu)'], ['batch', 'Oszczędnie (OpenAI Batch 24h · -50% ceny audio)']]) {
    const o = el('option', txt); o.value = val; ffExecPicker.append(o);
  }
  const ffRecChk = el('input'); ffRecChk.type = 'checkbox';
  const ffAiChk = el('input'); ffAiChk.type = 'checkbox';
  const ffEstBox = el('div', 'Wybierz spotkanie z listy powyżej, aby oszacować koszt.', 'quote-box');
  const ffSelectedBox = el('div', '', 'rewrite-card selected-panel-active');
  ffSelectedBox.hidden = true;

  const ffActionRow = el('div', '', 'btn-row');
  const ffEstBtn = el('button', 'Estymuj koszt spotkania');
  const ffRunBtn = el('button', 'Analizuj wybrane spotkanie', 'btn-primary');
  ffActionRow.append(ffEstBtn, ffRunBtn);

  const spkLabel = el('label', 'Twój mówca (wycięcie tylko Twoich minut):'); spkLabel.append(spkPicker);
  const modeLabel = el('label', 'Tryb analizy:'); modeLabel.append(modePicker);
  const ffExecLabel = el('label', 'Kolejka / cena OpenAI:'); ffExecLabel.append(ffExecPicker);
  const c1 = el('label', '', 'form-inline'); c1.append(ffRecChk, el('span', 'Mam zgodę na nagrywanie/przetwarzanie w wybranym profilu'));
  const c2 = el('label', '', 'form-inline'); c2.append(ffAiChk, el('span', 'Zezwalam na wysyłkę do chmury OpenAI'));
  const pickedTitle = el('div', '', 'wallet-title');
  ffSelectedBox.append(pickedTitle, spkLabel, ffLanguage, modeLabel, ffExecLabel, ffOptions.panel, c1, c2, ffActionRow, ffEstBox);

  const renderSessionTable = () => {
    sessionList.replaceChildren();
    const filtered = onlyNewChk.checked ? cachedSessions.filter(s => s.isNewUnanalyzed) : cachedSessions;
    const tbl = el('table', '', 'data-table');
    const thead = el('thead');
    const hr = el('tr');
    for (const h of ['Data', 'Tytuł', 'Czas', 'Źródło audio', 'Status Vault', 'Akcja']) hr.append(el('th', h));
    thead.append(hr);
    const tbody = el('tbody');
    for (const s of filtered) {
      const isPicked = pickedSession && pickedSession.id === s.id;
      const tr = el('tr', '', isPicked ? 'row-selected' : '');
      const basePickLabel = s.analyzedRecordId ? 'Ponów' : 'Wybierz';
      const pickBtn = el('button', isPicked ? '✓ Wybrano' : basePickLabel, isPicked ? 'btn-picked' : (s.driveMp3 && s.isNewUnanalyzed ? 'btn-accent' : ''));
      pickBtn.onclick = () => {
        pickedSession = s;
        ffOptions.azure.checked=false;
        for (const rowEl of tbody.querySelectorAll('tr')) rowEl.classList.remove('row-selected');
        for (const btnEl of tbody.querySelectorAll('button[data-pick-btn]')) {
          btnEl.classList.remove('btn-picked');
          btnEl.textContent = btnEl.dataset.baseLabel || 'Wybierz';
          if (btnEl.dataset.accentDefault === '1') btnEl.classList.add('btn-accent');
        }
        tr.classList.add('row-selected');
        pickBtn.classList.remove('btn-accent');
        pickBtn.classList.add('btn-picked');
        setLabel(pickBtn, '✓ Wybrano');

        ffSelectedBox.hidden = false;
        const srcTag = s.driveMp3 ? ` · MP3 z Drive (${s.driveMp3.sizeMiB} MB)` : ' · Tylko tekst (Fireflies)';
        pickedTitle.textContent = `WYBRANO: ${s.title} (${s.durationMinutes} min, ${s.sentenceCount} zdań${srcTag})`;
        spkPicker.replaceChildren();
        const promptOption = el('option', 'Wybierz swoją etykietę mówcy');
        promptOption.value = ''; promptOption.disabled = true; promptOption.selected = true;
        spkPicker.append(promptOption);
        const entries = Object.entries(s.speakerSeconds || {}).filter(([name]) => name.trim() && name.trim().toLowerCase() !== 'unknown');
        for (const [name, sec] of entries) {
          const o = el('option', `${name} (${(sec / 60).toFixed(1)} min)`);
          o.value = name;
          spkPicker.append(o);
        }
        ffEstBox.className = 'quote-box';
        ffEstBox.textContent = 'Zaznacz zgody poniżej i kliknij „Estymuj koszt spotkania” lub „Analizuj wybrane spotkanie”.';
        ffSelectedBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      };
      pickBtn.dataset.pickBtn = '1';
      pickBtn.dataset.baseLabel = basePickLabel;
      pickBtn.dataset.accentDefault = (s.driveMp3 && s.isNewUnanalyzed) ? '1' : '0';
      const tdBtn = el('td');
      if (s.analyzedRecordId) {
        const openBtn = el('button', 'Raport');
        openBtn.onclick = () => {
          selectedRecordId = s.analyzedRecordId;
          void loadView('dashboard');
        };
        tdBtn.append(openBtn, ' ', pickBtn);
      } else {
        tdBtn.append(pickBtn);
      }
      const tdStatus = el('td');
      tdStatus.append(el('span', s.analyzedRecordId ? `Raport (${s.analyzedScore ?? '?'}/5)` : 'Nowe', `gate-badge ${s.analyzedRecordId ? 'gate-ok' : 'gate-na'}`));
      const tdMedia = el('td');
      tdMedia.append(el('span', s.driveMp3 ? `MP3 (${s.driveMp3.sizeMiB} MB)` : 'Tylko tekst', `gate-badge ${s.driveMp3 ? 'gate-ok' : 'gate-na'}`));
      tr.append(
        el('td', String(s.dateIso || '').slice(0, 16).replace('T', ' ')),
        el('td', s.title),
        el('td', `${s.durationMinutes} min`),
        tdMedia,
        tdStatus,
        tdBtn
      );
      tbody.append(tr);
    }
    tbl.append(thead, tbody);
    sessionList.append(tbl);
  };
  onlyNewChk.onchange = () => renderSessionTable();

  ffEstBtn.onclick = async () => {
    if (!pickedSession) return;
    if (!spkPicker.value) {
      ffEstBox.className = 'quote-box status-error';
      ffEstBox.textContent = 'Wybierz swoją etykietę mówcy przed oszacowaniem kosztu.';
      return;
    }
    const spkSec = pickedSession.speakerSeconds?.[spkPicker.value] || (pickedSession.durationMinutes * 60 * 0.35);
    const hasAudio = Boolean(pickedSession.driveMp3) && modePicker.value !== 'text_only';
    try {
      const res = await coachApi({
        action: 'estimate_cost',
        profileId: $('profileSelect').value,
        planEstimate:true,mode:ffExecPicker.value,deepReview:ffOptions.deep.checked,
        modelId: hasAudio ? 'gpt-6.3-astra' : 'gpt-6.1-terra',
        audioMinutes: hasAudio ? pickedSession.durationMinutes : 0,
        speechRatio: hasAudio ? Math.min(1, Math.max(0.05, spkSec / Math.max(30, pickedSession.durationMinutes * 60))) : 1,
        textInputTokens: Math.max(500, pickedSession.sentenceCount * 24)
      });
      const e = res.estimate;
      ffEstBox.className = 'quote-box';
      ffEstBox.textContent = 'Szacowana rezerwacja dla obu modeli · '+e.planUsd.toFixed(3)+' USD · części audio '+e.clipCount+' · dodatkowe odsłuchy do '+e.maxReplays+'. Faktyczna liczba zależy od pauz i czasu mówcy.';
    } catch (err) {
      ffEstBox.className = 'quote-box status-error';
      ffEstBox.textContent = `Błąd estymacji: ${formatCoachError(err.message)}`;
    }
  };

  ffRunBtn.onclick = async () => {
    if (!pickedSession) return;
    if (!spkPicker.value) {
      ffEstBox.className = 'quote-box status-error';
      ffEstBox.textContent = 'Wybierz swoją etykietę mówcy. Jeśli nie ma etykiet, analiza osobista jest wstrzymana.';
      return;
    }
    ffRunBtn.disabled = true;
    ffEstBtn.disabled = true;
    const origLabel = ffRunBtn.textContent;
    ffRunBtn.textContent = 'Analizuję…';
    ffEstBox.className = 'quote-box status-running';
    const startedAt = Date.now();
    const updateElapsed = () => {
      const sec = Math.max(0, Math.round((Date.now() - startedAt) / 1000));
      const modeHint = pickedSession.driveMp3 && modePicker.value !== 'text_only'
        ? 'pobieranie Fireflies/Drive + cięcie mówcy + DSP + AI'
        : 'pobieranie transkrypcji Fireflies + ocena AI';
      ffEstBox.textContent = `Trwa analiza spotkania (${sec} s): ${modeHint}…`;
    };
    updateElapsed();
    const progressTimer = setInterval(updateElapsed, 1000);
    try {
      const res = await coachApi({
        action: 'analyze_fireflies_session',
        profileId: $('profileSelect').value,
        transcriptId: pickedSession.id,
        driveFileId: pickedSession.driveMp3?.id || null,
        userSpeaker: spkPicker.value,
        speakerConfirmed: true,
        mode: modePicker.value,deepReview:modePicker.value!=='text_only'&&ffOptions.deep.checked,
        language:ffLang.value,azureConsent:modePicker.value!=='text_only'&&ffOptions.takeConsent(),
        wordTimes:modePicker.value==='text_only'?null:await ffOptions.read(),
        executionMode: ffExecPicker.value === 'batch' ? 'batch' : 'sync',
        recordingConsent: ffRecChk.checked,
        cloudAiAuthorized: ffAiChk.checked
      });
      if (res.result?.status === 'queued_batch') {
        ffEstBox.className = 'quote-box status-ok';
        ffEstBox.textContent = `Zakolejkowano w OpenAI Batch API (-50% kosztu audio, ID: ${res.result.batchId}). Sprawdź wynik w sekcji „Kolejka OpenAI Batch 24h”.`;
        showToast('Zadanie wysłane do OpenAI Batch 24h (-50%).');
        void loadView('audio_library');
      } else if (res.result?.status === 'completed') {
        selectedRecordId = '';
        ffEstBox.className = 'quote-box status-ok';
        ffEstBox.textContent = 'Raport gotowy i zapisany w Vault.';
        if (res.audioFallbackReason === 'gdrive_auth_required') {
          showToast('Raport wygenerowany z tekstu (brak autoryzacji Google Drive OAuth dla MP3 — połącz w Settings).');
        } else if (res.audioFallbackReason) {
          showToast(`Raport wygenerowany z tekstu. Pominięto audio: ${formatCoachError(res.audioFallbackReason)}`);
        } else {
          showToast('Raport spotkania wygenerowany i zapisany w Vault!');
        }
        void loadView('dashboard');
      } else {
        const why = res.reason || res.result?.reason || res.result?.status || 'nieznany_powód';
        const hint = why === 'recording_consent_required' || why === 'cloud_ai_authorization_required'
          ? 'Zaznacz oba checkboxy zgód powyżej i uruchom ponownie.'
          : formatCoachError(why);
        ffEstBox.className = 'quote-box status-error';
        ffEstBox.textContent = `Wstrzymano analizę: ${hint}`;
        showToast(`Wstrzymano: ${hint}`);
      }
    } catch (err) {
      const readable = formatCoachError(err.message);
      ffEstBox.className = 'quote-box status-error';
      ffEstBox.textContent = `Błąd analizy: ${readable}`;
      showToast(`Błąd analizy: ${readable}`);
    } finally {
      clearInterval(progressTimer);
      ffRunBtn.textContent = origLabel;
      ffRunBtn.disabled = false;
      ffEstBtn.disabled = false;
    }
  };

  fetchBtn.onclick = async () => {
    fetchBtn.disabled = true;
    ffStatus.textContent = 'Ładowanie metadanych z Fireflies Pro i Google Drive...';
    try {
      const res = await coachApi({ action: 'list_fireflies_and_drive', profileId: $('profileSelect').value, limit: 50 });
      const driveInfo = res.driveOk
        ? `OK (${res.driveSource}, ${res.driveFileCount} MP3)`
        : res.driveError;
      cachedSessions = Array.isArray(res.sessions) ? res.sessions : [];
      ffStatus.textContent = `Fireflies: ${res.firefliesOk ? 'OK' : res.firefliesError} · Google Drive MP3: ${driveInfo} · Załadowano: ${cachedSessions.length} sesji · Nowych bez raportu: ${res.pendingCount ?? 0} (z audio: ${res.pendingWithAudioCount ?? 0}).`;
      renderSessionTable();
    } catch (err) {
      ffStatus.textContent = `Błąd wczytywania listy: ${err.message}`;
    } finally {
      fetchBtn.disabled = false;
    }
  };

  ffWrap.append(topBar, ffStatus, sessionList, ffSelectedBox);
  body.append(cardSection('Spotkania z Fireflies Pro i Google Drive', ffWrap));

  if (Array.isArray(data.interruptedJobs) && data.interruptedJobs.length) {
    const iWrap = el('div', '', 'form-stack');
    for (const job of data.interruptedJobs) {
      const card = el('div', '', 'bench-row');
      const hdr = el('div', '', 'bench-hdr');
      hdr.append(el('strong', job.title || job.meetingId), el('span', job.paid ? 'płatna' : 'bez kosztu', 'gate-badge gate-na'));
      const run = async (button, action, done) => {
        button.disabled = true;
        try {
          const r = await coachApi({ action, profileId: $('profileSelect').value, jobId: job.jobId });
          showToast(r.result && r.result.status !== 'completed' ? `Wstrzymano: ${formatCoachError(r.result.reason || r.result.status)}` : done);
        } catch (err) {
          showToast(`Nie udało się: ${formatCoachError(err.message)}`);
        }
        void loadView('audio_library');
      };
      const resumeBtn = el('button', job.paid ? 'Wznów analizę (płatna)' : 'Wznów analizę', 'mini-btn btn-accent');
      resumeBtn.onclick = () => run(resumeBtn, 'resume_coach_job', 'Analiza wznowiona i zapisana w Vault.');
      const dropBtn = el('button', 'Odrzuć', 'mini-btn');
      dropBtn.onclick = () => run(dropBtn, 'discard_coach_job', 'Przerwana analiza odrzucona.');
      hdr.append(resumeBtn, dropBtn);
      card.append(hdr);
      iWrap.append(card);
    }
    body.append(cardSection('Przerwane analizy (po restarcie)', iWrap));
  }

  if(data.queueUnavailable) body.append(el('p','Nie udało się zabezpieczyć lub odczytać części kolejki ('+data.queueUnavailable+'). Sprawdź dostęp do sejfu przed ponowieniem. Starszy plik może zawierać transkrypcję.','diag-box'));
  if (Array.isArray(data.pendingBatchJobs) && data.pendingBatchJobs.length) {
    const bWrap = el('div', '', 'form-stack');
    for (const job of data.pendingBatchJobs) {
      const card = el('div', '', 'bench-row');
      const hdr = el('div', '', 'bench-hdr');
      hdr.append(
        el('strong', `${job.title || job.meetingId} · Batch: ${job.batchId}`),
        el('span', job.batchStatus || 'validating', 'gate-badge gate-na')
      );
      const pollBtn = el('button', 'Sprawdź status Batch (-50%)', 'mini-btn btn-accent');
      pollBtn.onclick = async () => {
        pollBtn.disabled = true;
        try {
          const r = await coachApi({ action: 'poll_coach_batch', profileId: $('profileSelect').value, jobId: job.jobId });
          if (r.result?.status === 'completed') {
            showToast('Raport Batch 24h gotowy i zapisany w Vault!');
            selectedRecordId = '';
            void loadView('dashboard');
          } else {
            showToast(`Status Batch: ${r.result?.batchStatus || r.result?.status}`);
            void loadView('audio_library');
          }
        } catch (err) {
          showToast(`Błąd sprawdzania Batch: ${formatCoachError(err.message)}`);
        } finally {
          pollBtn.disabled = false;
        }
      };
      hdr.append(pollBtn);
      card.append(hdr);
      bWrap.append(card);
    }
    body.append(cardSection('Kolejka OpenAI Batch 24h (-50% kosztu audio)', bWrap));
  }

  // 2. Local File Manual Import (plus pending handoff from FF Assistant WrapUp)
  const form = el('div', '', 'form-stack');
  const handoff = data.pendingHandoff;
  if (handoff && handoff.transcriptText) {
    const hBox = el('div', '', 'tip-box');
    hBox.append(el('div', `Przekazano rozmowę z FF Assistant WrapUp: ${handoff.title}${handoff.client ? ` (${handoff.client})` : ''}`, 'wallet-title'));
    hBox.append(el('p', 'Wybierz docelowy profil w prawym górnym rogu, zaznacz zgody i uruchom analizę tekstu poniżej.'));
    const clrBtn = el('button', 'Wyczyść przekazany tekst', 'mini-btn');
    clrBtn.onclick = async () => {
      await coachApi({ action: 'clear_handoff', profileId: $('profileSelect').value });
      showToast('Wyczyszczono przekazany bufor.');
      void loadView('audio_library');
    };
    hBox.append(clrBtn);
    form.append(hBox);
  }
  const pathInput = el('input');
  pathInput.placeholder = 'Np. C:\\nagrania\\spotkanie.mp3 (lub zostaw puste dla tekstu)';
  const speakerInput = el('input');
  speakerInput.value = handoff?.speaker || 'Speaker 1';
  const langSelect = el('select');
  langSelect.append(el('option', 'Polski (pl)'), el('option', 'English (en)'));
  langSelect.options[0].value = 'pl';
  langSelect.options[1].value = 'en';
  const textArea = el('textarea');
  textArea.rows = 4;
  textArea.placeholder = 'Opcjonalna transkrypcja spotkania / notatki do analizy...';
  if (handoff?.transcriptText) {
    textArea.value = handoff.transcriptText;
  }

  const recChk = el('input'); recChk.type = 'checkbox';
  const aiChk = el('input'); aiChk.type = 'checkbox';
  const recLbl = el('label', '', 'form-inline'); recLbl.append(recChk, el('span', 'Mam zgodę na nagrywanie i analizę lokalną'));
  const aiLbl = el('label', '', 'form-inline'); aiLbl.append(aiChk, el('span', 'Zezwalam na wysyłkę do chmury OpenAI'));

  const localOptions=reviewOptions(data.azureConfigured);
  for(const field of [pathInput,textArea,speakerInput,langSelect])field.addEventListener('input',()=>{localOptions.azure.checked=false;});
  const localExecSel = el('select');
  for (const [val, txt] of [['sync', 'Szybko (Sync — wynik od razu)'], ['batch', 'Oszczędnie (OpenAI Batch 24h · -50% ceny audio)']]) {
    const o = el('option', txt); o.value = val; localExecSel.append(o);
  }
  const fpLabel = el('label', 'Ścieżka do pliku audio/wideo (.wav/.mp3/.m4a/.mp4):'); fpLabel.append(pathInput);
  const spLabel = el('label', 'Twój mówca:'); spLabel.append(speakerInput);
  const lnLabel = el('label', 'Język główny:'); lnLabel.append(langSelect);
  const exLabel = el('label', 'Kolejka / cena OpenAI:'); exLabel.append(localExecSel);
  const txLabel = el('label', 'Transkrypcja (opcjonalnie):'); txLabel.append(textArea);

  const estBox = el('div', '', 'quote-box');
  estBox.textContent = 'Wybierz tryb i sprawdź szacowaną rezerwację przed wysłaniem.';

  const estBtn = el('button', 'Estymuj koszt przed wysłką');
  estBtn.onclick = async () => {
    try {
      const res = await coachApi({
        action: 'estimate_cost',
        profileId: $('profileSelect').value,
        filePath: pathInput.value.trim() || null,
        planEstimate:true,mode:localExecSel.value,deepReview:localOptions.deep.checked,
        textInputTokens: Math.max(300, Math.round(textArea.value.length / 4))
      });
      const e = res.estimate;
      estBox.textContent = 'Szacowana rezerwacja · '+e.planUsd.toFixed(3)+' USD · części audio '+e.clipCount+' · dodatkowe odsłuchy do '+e.maxReplays+'. Ostateczny koszt zależy od nagrania i odpowiedzi.';
    } catch (err) {
      estBox.textContent = `Błąd estymacji: ${err.message}`;
    }
  };

  const runBtn = el('button', 'Uruchom analizę (z bramką zgód i budżetu)', 'btn-primary');
  runBtn.onclick = async () => {
    runBtn.disabled = true;
    const prevLbl = runBtn.textContent;
    runBtn.textContent = 'Analizuję…';
    estBox.className = 'quote-box status-running';
    estBox.textContent = 'Trwa przetwarzanie pliku / transkrypcji i ocena AI…';
    try {
      const res = await coachApi({
        action: 'analyze_local_file',
        profileId: $('profileSelect').value,
        filePath: pathInput.value.trim() || null,
        transcriptText: textArea.value,
        userSpeaker: speakerInput.value.trim() || 'Speaker 1',
        language: langSelect.value,
        deepReview:localOptions.deep.checked,wordTimes:await localOptions.read(),azureConsent:localOptions.takeConsent(),
        executionMode: localExecSel.value === 'batch' ? 'batch' : 'sync',
        recordingConsent: recChk.checked,
        cloudAiAuthorized: aiChk.checked
      });
      if (res.result?.status === 'queued_batch') {
        estBox.className = 'quote-box status-ok';
        estBox.textContent = `Zakolejkowano w OpenAI Batch API (-50%, ID: ${res.result.batchId}).`;
        showToast('Zadanie wysłane do OpenAI Batch 24h (-50%).');
        void loadView('audio_library');
      } else if (res.result?.status === 'completed') {
        selectedRecordId = '';
        showToast('Analiza zakończona i zapisana w Vault.');
        void loadView('dashboard');
      } else {
        const msg = formatCoachError(res.result?.reason || res.result?.status);
        estBox.className = 'quote-box status-error';
        estBox.textContent = `Wstrzymano: ${msg}`;
        showToast(`Wstrzymano: ${msg}`);
      }
    } catch (err) {
      const readable = formatCoachError(err.message);
      estBox.className = 'quote-box status-error';
      estBox.textContent = `Błąd analizy: ${readable}`;
      showToast(`Błąd analizy: ${readable}`);
    } finally {
      runBtn.textContent = prevLbl;
      runBtn.disabled = false;
    }
  };

  const row = el('div', '', 'btn-row');
  row.append(estBtn, runBtn);
  form.append(fpLabel, spLabel, lnLabel, exLabel, localOptions.panel, txLabel, recLbl, aiLbl, row, estBox);
  body.append(cardSection('Import pliku lokalnego i pre-estymator', form));
}

function renderSettings(data, body) {
  body.append(cardSection('Bezpieczeństwo i izolacja profili',
    el('p', `Aktywny profil: ${data.profileId}`),
    bulletList([
      'Szyfrowanie AES-256-GCM z osobnym kluczem dla każdej organizacji (OneDynamics / Alfavox / Prywatne).',
      'OpenAI API bez zapisywania danych w historii modelu oraz automatyczne usuwanie plików po 0/7 dniach.',
      'Blokada eksportu danych służbowych (OneDynamics/Alfavox) do prywatnych dysków i Notion bez zgody.',
      'Ochrona portfela: rezerwa $2.50 zastrzeżona dla asystenta na żywo, automatyczne pobieranie archiwum MP3 wyłączone.'
    ], '')
  ));

  const cs = data.coachSettings || {};
  const oauthSt = cs.driveOauthStatus || {};
  const driveBox = el('div', '', 'form-stack');

  const oaStatusBadge = el('span', oauthSt.connected
    ? `Google Drive OAuth POŁĄCZONO${oauthSt.hasRefreshToken ? ' (trwały refresh token AES-GCM)' : ' (sesyjnie)'}`
    : 'Google Drive OAuth niepodłączone (możesz podłączyć 1 kliknięciem lub użyć lokalnego folderu)',
  `gate-badge ${oauthSt.connected ? 'gate-ok' : 'gate-na'}`);
  const cidInput = el('input');
  cidInput.type = 'text';
  cidInput.value = cs.driveOauthClientId || cs.resolvedDriveClientId || '';
  cidInput.placeholder = 'Google OAuth Client ID (typ Desktop App, np. 12345-abc.apps.googleusercontent.com)';
  const csecInput = el('input');
  csecInput.type = 'password';
  csecInput.placeholder = 'Google OAuth Client Secret (opcjonalne dla części aplikacji Desktop)';
  const oaBtnRow = el('div', '', 'btn-row');
  const oaConnectBtn = el('button', 'Połącz Google Drive OAuth (1-klik w przeglądarce)', 'btn-primary');
  const oaDisconnectBtn = el('button', 'Rozłącz Google Drive OAuth');
  oaDisconnectBtn.disabled = !oauthSt.connected;
  oaConnectBtn.onclick = async () => {
    const cid = cidInput.value.trim();
    if (!cid) {
      showToast('Wklej Google OAuth Client ID przed połączeniem.');
      return;
    }
    oaConnectBtn.disabled = true;
    showToast('Otwieram okno logowania Google w przeglądarce...');
    try {
      const res = await coachApi({
        action: 'connect_drive_oauth',
        profileId: $('profileSelect').value,
        clientId: cid,
        clientSecret: csecInput.value.trim()
      });
      if (res.ok) {
        csecInput.value = '';
        showToast('Połączono Google Drive OAuth — token zapisany szyfrowanie w Vault!');
        void loadView('settings');
      } else {
        showToast(`Błąd OAuth: ${res.reason}`);
      }
    } catch (err) {
      showToast(`OAuth przerwane lub błąd: ${err.message}`);
    } finally {
      oaConnectBtn.disabled = false;
    }
  };
  oaDisconnectBtn.onclick = async () => {
    await coachApi({ action: 'disconnect_drive_oauth', profileId: $('profileSelect').value });
    showToast('Rozłączono Google Drive OAuth.');
    void loadView('settings');
  };
  oaBtnRow.append(oaConnectBtn, oaDisconnectBtn);

  const detectedList = (cs.detectedAudioDirs || []).length
    ? bulletList(cs.detectedAudioDirs, '')
    : el('p', 'Brak wykrytych lokalnych folderów nagrań.', 'muted-text');
  const dirInput = el('input');
  dirInput.type = 'text';
  dirInput.placeholder = 'Np. G:\\Mój dysk\\Fireflies Meetings\\Recordings';
  const addDirBtn = el('button', 'Dodaj folder audio', 'btn-accent');
  addDirBtn.onclick = async () => {
    if (!dirInput.value.trim()) return;
    const res = await coachApi({ action: 'update_coach_settings', profileId: $('profileSelect').value, addAudioDir: dirInput.value.trim() });
    if (res.ok) {
      showToast('Dodano folder nagrań.');
      void loadView('settings');
    } else {
      showToast(`Nie znaleziono folderu: ${res.reason}`);
    }
  };
  const customWrap = el('div', '', 'btn-row');
  for (const cd of (cs.customAudioDirs || [])) {
    const rb = el('button', `✕ Usuń: ${cd}`, 'mini-btn');
    rb.onclick = async () => {
      await coachApi({ action: 'update_coach_settings', profileId: $('profileSelect').value, removeAudioDir: cd });
      showToast('Usunięto własny folder.');
      void loadView('settings');
    };
    customWrap.append(rb);
  }
  const tokInput = el('input');
  tokInput.type = 'password';
  tokInput.placeholder = cs.driveTokenConfigured ? 'Token Google Drive aktywny w sesji (wklej nowy aby nadpisać)' : 'Opcjonalny sesyjny Bearer token Google Drive (tylko RAM)';
  const saveTokBtn = el('button', 'Zapisz token sesyjny Drive');
  saveTokBtn.onclick = async () => {
    const res = await coachApi({ action: 'update_coach_settings', profileId: $('profileSelect').value, driveAccessToken: tokInput.value.trim() });
    if (res.ok) {
      tokInput.value = '';
      showToast('Token Drive zapisany w pamięci sesji.');
      void loadView('settings');
    }
  };
  const retSel = el('select');
  for (const d of [0, 7, 30]) {
    const o = el('option', d === 0 ? '0 dni (usuwaj przeterminowane od razu)' : `${d} dni`);
    o.value = String(d);
    if (Number(cs.retentionDays ?? 7) === d) o.selected = true;
    retSel.append(o);
  }
  retSel.onchange = async () => {
    await coachApi({ action: 'update_coach_settings', profileId: $('profileSelect').value, retentionDays: Number(retSel.value) });
    showToast(`Zapisano retencję: ${retSel.value} dni.`);
  };
  const purgeNowBtn = el('button', 'Wyczyść przeterminowane nagrania teraz');
  purgeNowBtn.onclick = async () => {
    const res = await coachApi({ action: 'purge_media_now', profileId: $('profileSelect').value, retentionDays: Number(retSel.value) });
    showToast(`Usunięto plików: ${res.deletedCount ?? 0}`);
    void loadView('settings');
  };
  const rowDir = el('div', '', 'btn-row'); rowDir.append(addDirBtn, saveTokBtn);
  const rowRet = el('div', '', 'btn-row'); rowRet.append(retSel, purgeNowBtn);
  const detectLocalBtn = el('button', 'Wykryj foldery Google Drive / WASAPI (0-config)');
  const detectInfo = el('p', '', 'muted-text');
  detectLocalBtn.onclick = async () => {
    const res = await coachApi({ action: 'auto_detect_drive_dirs', profileId: $('profileSelect').value });
    if (res.ok) {
      detectInfo.textContent = `Wykryto foldery (${(res.detectedAudioDirs || []).length}): znaleziono ${res.audioFilesCount ?? 0} plików MP3/WAV/M4A.`;
      showToast(`Skan lokalny: ${res.audioFilesCount ?? 0} nagrań gotowych bez chmurowego OAuth.`);
    }
  };
  const oaStatusRow = el('div');
  oaStatusRow.append(oaStatusBadge);
  const advOauth = el('details', '', 'adv-details');
  advOauth.append(
    el('summary', 'Opcjonalne: własne poświadczenia Google Cloud (OAuth)'),
    el('div', 'Jednorazowe logowanie Google Drive (tylko odczyt):', 'wallet-title'),
    oaStatusRow,
    cidInput,
    csecInput,
    oaBtnRow
  );
  driveBox.append(
    el('div', 'Zalecane (bez konfiguracji chmury): Lokalny folder Google Drive / Fireflies / WASAPI', 'wallet-title'),
    detectLocalBtn,
    detectInfo,
    advOauth,
    el('div', 'Aktywnie skanowane foldery MP3/WAV:', 'wallet-title'),
    detectedList,
    customWrap,
    dirInput,
    tokInput,
    rowDir,
    el('div', `Polityka retencji lokalnych nagrań${cs.lastPurgeAtUtc ? ` (ostatnie czyszczenie: ${cs.lastPurgeAtUtc.slice(0, 16)})` : ''}:`, 'wallet-title'),
    rowRet
  );
  body.append(cardSection('Synchronizacja Google Drive / foldery lokalne i retencja', driveBox));

  const sdBox = el('div', '', 'form-stack');
  const recToggle = el('input'); recToggle.type = 'checkbox'; recToggle.checked = sdSessionConsent;
  const aiToggle = el('input'); aiToggle.type = 'checkbox'; aiToggle.checked = sdSessionCloudAi;
  recToggle.onchange = () => changeRecordingConsent(recToggle.checked);
  aiToggle.onchange = () => { sdSessionCloudAi = aiToggle.checked; };
  const l1 = el('label', '', 'form-inline'); l1.append(recToggle, el('span', 'Zgoda na nagrywanie mikrofonu / analizę w tej sesji (Stream Deck w panelu bocznym)'));
  const l2 = el('label', '', 'form-inline'); l2.append(aiToggle, el('span', 'Zgoda na wysyłkę do OpenAI przy akcjach Stream Deck w tej sesji'));
  const recState = data.recordingStatus?.recording
    ? `Aktywne nagrywanie (profil: ${data.recordingStatus.activeProfileId})`
    : (data.recordingStatus?.lastTrainingWavPath ? `Ostatnie nagranie gotowe: ${data.recordingStatus.lastTrainingWavPath}` : 'Brak aktywnego nagrania treningowego.');
  const cliCmd = `powershell -NoLogo -NoProfile -ExecutionPolicy Bypass -File "<katalog-FF-Assistant>\\scripts\\Invoke-CoachStreamDeck.ps1" -Action start_daily_drill -Profile ${data.profileId}`;
  const cliBox = el('pre', `Komenda dla Elgato Stream Deck MK.2 (System -> Open):\n${cliCmd}\n\nDostępne -Action: start_training | stop_recording | analyze_last_meeting | analyze_last_utterance | show_top_feedback | start_daily_drill\n(Dla nagrywania/analizy dopisz: -Consent -CloudAiAuthorized)`, 'quote-box');
  cliBox.style.whiteSpace = 'pre-wrap';
  const genSdBtn = el('button', 'Wygeneruj 6 gotowych skrótów .cmd dla Stream Decka', 'btn-accent');
  const sdPackInfo = el('p', cs.streamDeckOutDir ? `Folder docelowy skrótów .cmd: ${cs.streamDeckOutDir}` : '', 'muted-text');
  genSdBtn.onclick = async () => {
    const res = await coachApi({ action: 'generate_stream_deck_pack', profileId: $('profileSelect').value });
    if (res.ok) {
      sdPackInfo.textContent = `Wygenerowano ${(res.files || []).length} skrótów .cmd w: ${res.outDir}`;
      showToast('Wygenerowano paczkę przycisków dla Elgato Stream Deck MK.2!');
    }
  };
  const azText = `Azure Pronunciation Assessment: ${cs.azureSpeechConfigured ? 'SKONFIGUROWANE (AZURE_SPEECH_KEY aktywny)' : 'nieaktywne (działa lokalny analizator PL->EN $0.00)'}`;
  sdBox.append(el('p', `Stan mikrofonu WASAPI: ${recState}`, 'muted-text'), el('p', azText, 'muted-text'), l1, l2, genSdBtn, sdPackInfo, cliBox);
  body.append(cardSection('Elgato Stream Deck MK.2, mikrofon WASAPI i Azure Speech', sdBox));
}

function compareCoachRuns(runs) {
  const keys=['voice','prosody','rhetoric','meeting','language','correlation','practice','reliability'];
  if(runs.length<2 || runs.length>10) throw Error('Wybierz od 2 do 10 serii.');
  const maps=runs.map(rows=>{
    if(!Array.isArray(rows)||!rows.length||rows.length>200) throw Error('Każda seria musi zawierać od 1 do 200 próbek.');
    const map=new Map();
    for(const row of rows){
      const id=row?.sampleId;
      if(typeof id!=='string'||!id.trim()||map.has(id)||!row.scores||typeof row.scores!=='object'||Array.isArray(row.scores))
        throw Error('Sprawdź unikalne sampleId i pole scores.');
      map.set(id,row);
    }
    return map;
  });
  const result=keys.map(key=>({key,count:0,stable:0,max:null,worst:null}));
  for(const [id,first] of maps[0]){
    const rows=maps.map(m=>m.get(id));
    if(!['pl','en'].includes(first.language)||!first.scenario||rows.some(r=>!r||r.language!==first.language||r.scenario!==first.scenario)||maps.some(m=>m.size!==maps[0].size))
      throw Error('Serie muszą mieć te same próbki, języki i scenariusze.');
    for(const d of result){
      const scores=rows.map(r=>r.scores[d.key]);
      if(scores.some(x=>x!=null&&(!Number.isInteger(x*2)||typeof x!=='number'||x<1||x>5))) throw Error('Oceny od 1 do 5 co 0,5 lub null.');
      if(scores.some(x=>x==null)) continue;
      const range=Math.max(...scores)-Math.min(...scores);
      d.count++;
      if(range<=0.5)d.stable++;
      if(d.max===null||range>d.max){d.max=range;d.worst=id;}
    }
  }
  return {runs:runs.length,samples:maps[0].size,result};
}

function blindReviewPanel(){
  const panel=el('details','','lesson-detail');
  panel.append(el('summary','FF-267 · Ślepa ocena przez dwóch trenerów'),
    el('p','Użyj próbek syntetycznych lub dopuszczonych do oceny. Wczytaj plik JSON zawierający wyłącznie język, typ sytuacji, zgodę i oceny AI. Klucz losowania zostanie w lokalnym profilu. Żaden plik nie zostanie wysłany do trenerów.','muted-text'));
  const status=el('p'); status.setAttribute('role','status');
  const save=(value,name)=>{
    const a=el('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:'application/json'}));
    a.download=name+'.json'; a.click(); setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  };
  const button=(label,fn)=>{const b=el('button',label,'mini-btn');b.onclick=async()=>{
    b.disabled=true;try{await fn();}catch{status.textContent='Sprawdź format plików, profil i kod badania.';}finally{b.disabled=false;}
  };return b;};
  const input=(title,type='file')=>{
    const label=el('label',title+' '),x=el('input'); x.type=type;
    if(type==='file') x.accept='.json';label.append(x);panel.append(label);return x;
  };
  panel.append(button('Pobierz wzór 20 próbek',()=>save(Array.from({length:20},(_,i)=>({
    sampleId:'S'+(i+1),language:i%2?'pl':'en',permission:'synthetic',scenario:['decision','update','objection','question','escalation'][i%5],
    scores:{voice:null,prosody:null,rhetoric:null,meeting:null,language:null,correlation:null,practice:null,reliability:null}
  })),'FF267-wzor')));
  const repeat=el('details','','lesson-detail');
  repeat.append(el('summary','Powtarzalność ocen AI'),el('p','Użyj osobnego pliku ze wzoru dla każdej analizy. Zachowaj sampleId dla tego samego nagrania i te same ustawienia modelu. Pliki są porównywane lokalnie. Wynik mierzy rozrzut, nie trafność ocen.'));
  const files=el('input'),out=el('div');
  files.type='file'; files.multiple=true; files.accept='.json'; files.setAttribute('aria-label','Serie ocen JSON');
  out.setAttribute('role','status');
  files.onchange=()=>out.replaceChildren();
  repeat.append(files,button('Porównaj serie',async()=>{
    out.replaceChildren();
    files.disabled=true;
    try{
      const list=Array.from(files.files);
      if(list.length>10||list.some(f=>f.size>1000000))throw Error('Maksymalnie 10 plików po 1 MB.');
      const report=compareCoachRuns(await Promise.all(list.map(async f=>JSON.parse(await f.text()))));
      out.append(el('p',report.runs+' serii · '+report.samples+' próbek. Stabilne oceny mają rozstęp do 0,5 pkt. Braki pomijamy.'));
      const labels=['Głos','Prozodia','Retoryka','Spotkanie','Język','Korelacja','Ćwiczenia','Wiarygodność'];
      report.result.forEach((d,i)=>out.append(el('p',labels[i]+' · '+(d.count?
        'stabilne '+d.stable+'/'+d.count+' · maks. rozstęp '+d.max.toLocaleString('pl-PL')+(d.max>0.5?' · sprawdź '+d.worst:''):'brak pełnych ocen')+' · braki '+(report.samples-d.count))));
      out.append(button('Pobierz wynik JSON',()=>save(report,'FF267-powtarzalnosc')));
    }catch(e){out.textContent=e instanceof SyntaxError?'Nieprawidłowy JSON.':e.message;}
    finally{files.disabled=false;}
  }),out);
  panel.append(repeat);
  const samples=input('Plik ocen AI'), downloads=el('div','','btn-row');
  const profileId=$('profileSelect').value;
  panel.append(button('Przygotuj dwie talie',async()=>{
    const rows=JSON.parse(await samples.files[0].text());
    const res=await coachApi({action:'export_blind_cards',profileId,samples:rows.map(({permission,scenario,language,scores})=>({permission,scenario,language,scores}))});
    if(!res.ok || !panel.isConnected)return;
    code.value=res.recordId;downloads.replaceChildren();
    res.cards.forEach((deck,i)=>downloads.append(button('Pobierz karty '+(i+1),()=>save(deck,'FF267-'+(i+1)))));
    downloads.append(button('Pobierz prywatny spis próbek',()=>save(res.index,'FF267-prywatny-spis')));
    status.textContent='Zachowaj kod badania i spis wyłącznie dla siebie. Do każdej talii przypisz nagrania według kodów. Oceny od 1 do 5 co 0,5. Brak danych oznacz przez null. Każdy trener wpisuje czas dowodu w ms, mocną stronę, ćwiczenie i pewność (low, medium lub high).';
  }),downloads);
  const code=input('Kod badania','text'),a=input('Wypełniona talia 1'),b=input('Wypełniona talia 2');
  panel.append(button('Oblicz zgodność',async()=>{
    const decks=await Promise.all([a,b].map(async x=>JSON.parse(await x.files[0].text()).map(({code,scores,wrongSpeaker,unsupportedAudio,timestampMs,strength,exercise,confidence})=>({code,scores,wrongSpeaker,unsupportedAudio,timestampMs,strength,exercise,confidence}))));
    const res=await coachApi({action:'evaluate_blind_cards',recordId:code.value.trim(),profileId,decks});
    if(!res.ok || !panel.isConnected)return;
    const c=res.comparison.calibration;
    status.textContent='Zgodne pary ocen głosu · '+c.n+'. '+(c.ready?
      'Średnia różnica AI względem trenerów · '+c.bias.toFixed(2)+' pkt. Średni błąd bezwzględny · '+c.mae.toFixed(2)+' pkt.':
      'Pilotaż głosu wymaga ≥20 kompletnych par PL i EN, różnych sytuacji, dowodów i kontroli źródeł przez obu trenerów.')+
      ' Brakujące opisy lub czasy · '+res.comparison.evidence.missingEvidence+'. Pełne wymiary · '+res.comparison.completeDimensions.length+'/8. Błędy mówcy · '+res.comparison.flags.wrongSpeaker+'. Oceny audio bez podstaw · '+res.comparison.flags.unsupportedAudio+'.';
    save(res.comparison,'FF267-zgodnosc');
  }),status);
  return panel;
}

function renderApiUsage(data, body) {
  const w = data.wallet || {};
  const tbl = el('table', '', 'data-table');
  const thead = el('thead');
  const hr = el('tr');
  for (const h of ['Model', 'Audio / min', 'Input / 1M', 'Output / 1M', 'Audio support']) hr.append(el('th', h));
  thead.append(hr);
  const tbody = el('tbody');
  for (const m of Object.values(data.pricingCatalog || {})) {
    const tr = el('tr');
    tr.append(
      el('td', m.modelId),
      el('td', m.audioPerMinuteUsd ? `$${m.audioPerMinuteUsd}` : `${m.audioTokensPerMinute} tok`),
      el('td', `$${m.inputUsdPerMillionTokens}`),
      el('td', `$${m.outputUsdPerMillionTokens}`),
      el('td', m.supportsAudioInput ? 'TAK' : 'Tylko tekst')
    );
    tbody.append(tr);
  }
  tbl.append(thead, tbody);

  body.append(cardSection('Stan współdzielonego portfela ($10 USD)',
    el('p', `Początkowy + dopłaty: $${Number(w.initialUsd ?? 10).toFixed(2)} · Wydane Coach: $${Number(w.spentUsd ?? 0).toFixed(4)} · Wydane Asystent na żywo: $${Number(w.liveSpentUsd ?? 0).toFixed(4)}`),
    el('p', `Zarezerwowane w locie: $${Number(w.heldUsd ?? 0).toFixed(4)} · Pozostały limit testowy ($2.00): $${Number(w.pocRemainingUsd ?? 2).toFixed(2)}`)
  ));
  body.append(cardSection('Katalog modeli i stawek OpenAI', tbl));

  // Kalibracja jakości (20 próbek)
  const bWrap = el('div', '', 'form-stack');
  const bCloudChk = el('input'); bCloudChk.type = 'checkbox';
  const bCloudLbl = el('label', '', 'form-inline');
  bCloudLbl.append(bCloudChk, el('span', 'Zgoda na płatny test tekstu w chmurze (20 próbek, limit twardy $2.00)'));
  const bBtns = el('div', '', 'btn-row');
  const bOfflineBtn = el('button', 'Uruchom test offline 20 próbek ($0.00)', 'btn-accent');
  const bCloudBtn = el('button', 'Test tekstu w chmurze (max $2.00)');
  bOfflineBtn.onclick = async () => {
    bOfflineBtn.disabled = true;
    try {
      const res = await coachApi({ action: 'run_benchmark', profileId: $('profileSelect').value, useCloudAi: false });
      if (res.ok) {
        showToast('Test offline (20 próbek PL/EN) zakończony.');
        void loadView('api_usage');
      }
    } finally { bOfflineBtn.disabled = false; }
  };
  bCloudBtn.onclick = async () => {
    if (!bCloudChk.checked) {
      showToast('Zaznacz zgodę na płatny test tekstu w chmurze.');
      return;
    }
    bCloudBtn.disabled = true;
    try {
      const res = await coachApi({ action: 'run_benchmark', profileId: $('profileSelect').value, useCloudAi: true, cloudAiAuthorized: true });
      if (res.ok) {
        showToast('Test tekstu w chmurze zakończony.');
        void loadView('api_usage');
      } else {
        showToast(`Wstrzymano: ${formatCoachError(res.reason)}`);
      }
    } catch (err) {
      showToast(`Błąd kalibracji: ${formatCoachError(err.message)}`);
    } finally { bCloudBtn.disabled = false; }
  };
  bBtns.append(bOfflineBtn, bCloudBtn);
  bWrap.append(bCloudLbl, bBtns);

  const lb = data.latestBenchmark;
  if (lb && lb.variants) {
    const badgeCls = lb.calibratedZeroToHundredReady ? 'gate-ok' : 'gate-warn';
    const badgeTxt = lb.calibratedZeroToHundredReady
      ? 'SKALA 0–100 SKALIBROWANA (Go/No-Go PASS w chmurze)'
      : `Skala tymczasowa 1–5 (${lb.mode} · rekomendowany wariant: ${lb.recommendedVariant || 'brak'})`;
    const badgeRow = el('div');
    badgeRow.append(el('span', badgeTxt, `gate-badge ${badgeCls}`));
    bWrap.append(badgeRow);
    const bTbl = el('table', '', 'data-table');
    const btHead = el('thead');
    const bhr = el('tr');
    for (const h of ['Wariant', 'Próbki', 'Accuracy', 'Cytaty', 'Halucynacje', 'StdDev', 'Koszt', 'Go/No-Go']) bhr.append(el('th', h));
    btHead.append(bhr);
    const btBody = el('tbody');
    for (const v of Object.values(lb.variants)) {
      const tr = el('tr');
      for (const val of [
        v.variant,
        `${v.evaluatedCount}/${v.targetCount}`,
        v.avgAccuracy ?? 'brak oceny trenerów',
        `${Math.round((v.quoteMatchRate || 0) * 100)}%`,
        `${Math.round((v.hallucinationRate || 0) * 100)}%`,
        v.repeatabilityStdDev,
        `$${Number(v.totalCostUsd || 0).toFixed(4)}`,
        v.goNoGo==='NOT_EVALUATED'?'Brak kalibracji':v.goNoGo
      ]) {
        tr.append(el('td', String(val)));
      }
      btBody.append(tr);
    }
    bTbl.append(btHead, btBody);
    bWrap.append(bTbl);
  }
  body.append(cardSection('Test techniczny i ślepa ocena (20 próbek PL/EN)', bWrap,blindReviewPanel()));
}

// FF-256 / REQ-VC31: 12-week voice programme, daily session, checkpoints and station checklist.
function renderStationChecklist(data, body, { compact = false } = {}) {
  const vp = data.voiceProgram;
  if (!vp?.checklistItems) return;
  const profileId = $('profileSelect').value;
  const prev = new Set(vp.checklist?.checked || []);
  const wrap = el('div', '', 'form-stack');
  const boxes = [];
  let group = null;
  for (const item of vp.checklistItems) {
    if (item.group !== group) { group = item.group; wrap.append(el('div', group, 'wallet-title')); }
    const chk = el('input');
    chk.type = 'checkbox';
    chk.dataset.id = item.id;
    chk.checked = prev.has(item.id);
    boxes.push(chk);
    const lbl = el('label', '', 'form-inline');
    lbl.append(chk, el('span', item.text));
    wrap.append(lbl);
  }
  const status = el('p', vp.checklist ? `Ostatnie sprawdzenie: ${String(vp.checklist.atUtc).slice(0, 16).replace('T', ' ')} · ${vp.checklist.checked.length}/${vp.checklistItems.length}` : 'Jeszcze nie sprawdzano stanowiska.', 'muted-text');
  const save = el('button', 'Stanowisko gotowe — zapisz', 'btn-accent');
  save.onclick = async () => {
    const res = await coachApi({ action: 'save_station_checklist', profileId, checkedIds: boxes.filter(b => b.checked).map(b => b.dataset.id) });
    if (!res.ok) { showToast(`Nie zapisano: ${res.reason}`); return; }
    status.textContent = `Zapisano: ${res.checklist.checked.length}/${vp.checklistItems.length}${res.checklist.complete ? ' — wszystko gotowe.' : ` · do poprawy: ${res.checklist.missing.length}`}`;
    showToast(res.checklist.complete ? 'Stanowisko gotowe.' : 'Zapisano checklistę — część punktów do poprawy.');
  };
  wrap.append(status, save);
  if (compact) {
    const det = document.createElement('details');
    det.append(Object.assign(document.createElement('summary'), { textContent: 'Checklista stanowiska: mikrofon, kamera, postawa (przed nagraniem)' }), wrap);
    body.append(cardSection('Przed nagraniem', det));
  } else {
    body.append(cardSection('Checklista stanowiska — mikrofon, kamera i ciało', wrap));
  }
}

function renderVoiceProgram(data, body) {
  const vp = data.voiceProgram;
  if (!vp) return;
  const profileId = $('profileSelect').value;
  const wrap = el('div', '', 'form-stack');
  const refresh = () => { void loadView(currentView); };
  if (!vp.started) {
    wrap.append(el('p', '12 tygodni, 5 etapów: Fundament → Brzmienie → Wyrazistość → Ekspresja → Poziom dziennikarski. Codziennie 10–15 min: priorytet z Mapy głosu + ćwiczenie + nagranie porównawcze. Testy kontrolne T4/T8/T12.', 'muted-text'));
    if (!vp.hasVoiceMap) wrap.append(el('div', 'Najpierw zrób Mapę głosu (3 próby) — będzie punktem odniesienia „tydzień 0”.', 'quote-box status-error'));
    const start = el('button', 'Rozpocznij program 12 tygodni', 'btn-accent');
    start.onclick = async () => {
      const res = await coachApi({ action: 'start_voice_program', profileId });
      if (!res.ok) { showToast(`Nie rozpoczęto: ${res.reason}`); return; }
      refresh();
    };
    wrap.append(start);
    body.append(cardSection('Program emisji głosu — 12 tygodni', wrap));
    return;
  }
  const pos = vp.position;
  wrap.append(el('p', `Tydzień ${pos.week}/12 · Etap ${pos.stage}/5: ${pos.stageTitle}${pos.finished ? ' · program ukończony' : ''}`, 'wallet-title'));
  const bar = el('div', '', 'btn-row');
  for (const s of vp.stages) {
    const chip = el('span', `${s.stage}. ${s.title} (tyg. ${s.weeks[0]}–${s.weeks[1]})`, s.stage === pos.stage ? 'quote-box after' : 'muted-text');
    bar.append(chip);
  }
  wrap.append(bar, el('p', pos.stageFocus, 'muted-text'));

  const cp = vp.checkpoints;
  if (cp?.dueCheckpoint) {
    const due = el('div', '', 'rewrite-card');
    due.append(el('div', `Test kontrolny ${cp.dueCheckpoint.label} jest do zrobienia`, 'wallet-title'),
      el('p', 'Powtórz te same 3 próby co w diagnozie startowej. Wynik zestawimy z tygodniem 0 w zakładce Progress.'));
    const run = el('button', `Uruchom test ${cp.dueCheckpoint.label} (3 próby)`, 'btn-accent');
    run.onclick = () => { voiceWizardOpen = true; void loadView('training_center'); };
    due.append(run);
    wrap.append(due);
  }

  const t = vp.today;
  if (t) {
    const card = el('div', '', 'rewrite-card');
    card.append(el('div', `Dzisiejsza sesja · ok. ${t.totalMinutes} min · 3 elementy${t.personalised ? ' · dopasowana do Mapy głosu' : ''}`, 'wallet-title'));
    t.elements.forEach((e, i) => {
      card.append(el('p', `${i + 1}. ${e.title} (${e.minutes} min)${e.kind === 'drill' ? ` · poziom ${e.level}/${e.levelCount}` : ''}`), el('div', e.text, e.kind === 'drill' ? 'quote-box after' : 'muted-text'));
    });
    const done = el('button', 'Sesja zrobiona', 'btn-accent');
    done.onclick = async () => {
      const drill = t.elements.find(e => e.kind === 'drill');
      const latestTake = abPracticeByRecord.get(selectedRecordId || 'latest')?.practice || pendingTrainingScenario?.lastResult?.practice || null;
      const hasValidTake = latestTake && latestTake.status === 'measured';
      const res = await coachApi({
        action: 'complete_program_session',
        profileId,
        exerciseId: drill.exerciseId,
        criteria: Array.isArray(drill.criteria) ? drill.criteria : undefined,
        measurements: hasValidTake ? latestTake : undefined
      });
      if (!res.ok) { showToast(`Nie zapisano: ${res.reason}`); return; }
      const lastEv = res.voiceProgram?.today?.elements?.find(e => e.kind === 'drill');
      showToast(hasValidTake
        ? `Zapisano i zweryfikowano sesję na podstawie nagrania (poziom ${lastEv?.level ?? drill.level}/${lastEv?.levelCount ?? drill.levelCount}).`
        : 'Zapisano trening. Brak nagrania z pomiarami — poziom ćwiczenia zmieni się po zweryfikowanej próbie A/B.');
      refresh();
    };
    card.append(done);
    wrap.append(card);
  }

  const ctl = el('div', '', 'btn-row');
  const back = el('button', 'Powtórz poprzedni tydzień');
  back.disabled = pos.week <= 1;
  back.onclick = async () => { await coachApi({ action: 'adjust_voice_program', profileId, delta: -1 }); refresh(); };
  const fwd = el('button', 'Przejdź do następnego tygodnia');
  fwd.disabled = pos.week >= 12;
  fwd.onclick = async () => { await coachApi({ action: 'adjust_voice_program', profileId, delta: 1 }); refresh(); };
  const manual = el('button', 'Test porównawczy teraz');
  manual.onclick = () => { voiceWizardOpen = true; void loadView('training_center'); };
  ctl.append(back, fwd, manual);
  wrap.append(el('p', `Sesji zrobionych: ${vp.sessionsDone}`, 'muted-text'), ctl);

  const det = document.createElement('details');
  det.append(Object.assign(document.createElement('summary'), { textContent: 'Wariant: 8-etapowa lekcja indywidualna (ok. 16 min)' }), bulletList(vp.lesson, ''));
  wrap.append(det);
  body.append(cardSection('Program emisji głosu — 12 tygodni', wrap));
}

function renderProgramTrend(data, body) {
  const cp = data.voiceProgram?.checkpoints;
  if (!data.voiceProgram?.started || !cp) return;
  const box = el('div', '', 'form-stack');
  if (!cp.hasWeek0) {
    box.append(el('p', 'Brak Mapy głosu z tygodnia 0 — zrób diagnozę, aby mierzyć trend.', 'muted-text'));
  } else {
    box.append(el('p', `Tydzień 0: ${String(cp.week0CreatedAtUtc).slice(0, 10)} · program: tydzień ${data.voiceProgram.position.week}/12`, 'muted-text'));
    const sign = v => (v === null || v === undefined ? 'n/a' : `${v > 0 ? '+' : ''}${v}`);
    const tbl = el('table', '', 'data-table');
    const hr = el('tr');
    for (const h of ['Test', 'Status', 'Zakres F0 (półtony)', 'Modulacja (Hz)', 'Tempo (sł/min)', 'Tempo pod presją (pp)', 'Zamknięte priorytety']) hr.append(el('th', h));
    tbl.append(hr);
    for (const c of cp.checkpoints) {
      const tr = el('tr');
      const d = c.comparison?.deltas;
      tr.append(
        el('td', c.label),
        el('td', c.done ? `zrobiony ${String(c.baselineCreatedAtUtc).slice(0, 10)}` : (c.due ? 'do zrobienia' : 'przed terminem')),
        el('td', d ? sign(d.pitchRangeSemitones) : '—'),
        el('td', d ? sign(d.pitchStdDevHz) : '—'),
        el('td', d ? sign(d.wpm) : '—'),
        el('td', d ? sign(d.pressureWpmShiftPct) : '—'),
        el('td', c.comparison ? (c.comparison.resolvedPriorities.join(', ') || 'brak') : '—')
      );
      tbl.append(tr);
    }
    box.append(tbl);
    if (cp.trendVsWeek0) {
      const tr = cp.trendVsWeek0;
      box.append(el('p', `Ostatni pomiar vs tydzień 0 (${tr.daysBetween} dni): zakres F0 ${sign(tr.deltas.pitchRangeSemitones)} półtonu, tempo ${sign(tr.deltas.wpm)} sł/min.`));
    }
  }
  body.append(cardSection('Program 12 tygodni — trend Przed/Po względem tygodnia 0', box));
}

// FF-255 / REQ-VC29: journalist prosody card (measured vs AI observation vs "brak pomiaru akustycznego").
function renderJournalistProsody(data, body) {
  const pr = data.latestReport?.prosody;
  if (!pr) return;
  const box = el('div', '', 'form-stack');
  const measured = pr.status === 'measured';
  box.append(el('div', pr.label, measured ? 'quote-box status-ok' : 'quote-box status-error'));
  const na = 'brak pomiaru akustycznego';
  const kpis = el('div', '', 'kpi-grid');
  const tempo = pr.tempo || {};
  for (const [l, v] of [
    ['Kadencja / antykadencja', pr.cadence?.status === 'measured' && pr.cadence?.alignment === 'sentence_verified' ? `↑ ${pr.cadence.anticadenceCount} z ${pr.cadence.phrases} zdań` : 'brak wiarygodnego dopasowania końców zdań'],
    ['Pauzy długie / krótkie', pr.pauses?.status === 'measured' ? `${pr.pauses.logicalOrPsychological} / ${pr.pauses.shortPauses ?? 'brak danych'}` : na],
    ['Tempo', tempo.status === 'measured' ? `${tempo.wpm} słów/min (ref. ${tempo.reference.min}–${tempo.reference.max}, ${tempo.reference.label})` : na],
    ['Gasnące końcówki', pr.endings?.status === 'measured' ? `${pr.endings.cadenceDropPct}% fraz` : na]
  ]) {
    const c = el('div', '', 'kpi-card');
    c.append(el('div', l, 'wallet-title'), el('div', String(v), 'kpi-value'));
    kpis.append(c);
  }
  box.append(kpis);
  const ls = pr.logicalStress || {};
  box.append(el('div', 'Akcent logiczny (zdaniowy)', 'wallet-title'));
  if (ls.observations?.length) {
    box.append(bulletList(ls.observations.map(o => `${o.text} — „${o.quote}” [obserwacja AI]`), ''));
  } else {
    box.append(el('p', measured ? ls.note : 'Brak nagrania — akcentu logicznego nie oceniamy z samej transkrypcji.', 'muted-text'));
  }
  if (pr.wordStress?.exceptions?.length) {
    box.append(el('div', 'Akcent wyrazowy — wyjątki w Twoim tekście (wskazówka z tekstu)', 'wallet-title'),
      bulletList(pr.wordStress.exceptions.map(e => `${e.display} — ${e.exception}`), ''));
  }
  box.append(el('div', 'Priorytety (maks. 3): przyczyna → ćwiczenie', 'wallet-title'));
  const priorities = (pr.priorities || []).filter(p =>
    p.id !== 'filled_pauses' && (p.id !== 'anticadence' || pr.cadence?.alignment === 'sentence_verified'));
  if (!priorities.length) {
    box.append(el('p', measured ? 'Brak istotnych problemów prozodii w pomiarze.' : 'Priorytety prozodii wymagają nagrania audio.', 'muted-text'));
  }
  for (const p of priorities) {
    const card = el('div', '', 'rewrite-card');
    card.append(el('div', `${p.title} · ${p.source === 'measured' ? 'pomiar' : 'obserwacja AI'}`, 'wallet-title'));
    if (p.quote) card.append(el('div', `„${p.quote}”`, 'quote-box before'));
    card.append(el('p', p.evidence), el('p', `Przyczyna: ${p.cause}`, 'muted-text'), el('div', `Ćwiczenie: ${p.drill}`, 'quote-box after'));
    box.append(card);
  }
  const open = el('button', 'Otwórz Edytor Partytury', 'btn-accent');
  open.onclick = () => { void loadView('training_center'); };
  box.append(open);
  body.append(cardSection('Prozodia dziennikarska — kadencja, akcent, pauzy, tempo', box));
}

// FF-255 / REQ-VC30: interactive reading score editor ("Edytor Partytury").
const scoreState = { markup: '', title: '', genre: 'news', recordId: null, readings: {} };

function renderScorePrompter(parsed, target) {
  target.replaceChildren();
  for (const s of parsed.sentences) {
    const line = el('p', '', 'score-line');
    if (s.intent) line.append(el('span', `[${s.intent}] `, 'muted-text'));
    for (const p of s.phrases) {
      for (const w of p.words) {
        const span = el('span', `${w.text} `);
        if (w.stressed) { span.style.fontWeight = '700'; span.style.textDecoration = 'underline'; }
        line.append(span);
      }
      if (p.contour) line.append(el('span', p.contour === 'rise' ? '↑ ' : '↓ ', 'score-mark'));
      if (p.endPause) line.append(el('span', p.endPause === 'long' ? '‖ ' : '│ ', 'score-mark'));
      if (p.breathAfter) line.append(el('span', '(oddech) ', 'muted-text'));
    }
    target.append(line);
  }
}

function renderScoreReading(reading, target) {
  target.replaceChildren();
  const r = reading;
  target.append(el('p', `Tempo całości: ${r.overallWpm ?? 'n/a'} słów/min · frazy z liczbami: ${r.numericWpm ?? 'n/a'} · pozostałe: ${r.otherWpm ?? 'n/a'} · zgodność ↑/↓: ${r.contourMatchPct ?? 'n/a'}% · pauzy // ≥ 0,5 s: ${r.longPauseOkPct ?? 'n/a'}% · dopasowanie: ${r.alignment}`));
  if (r.note) target.append(el('div', r.note, 'quote-box status-error'));
  if (r.units?.length) {
    const tbl = el('table', '', 'data-table');
    const head = el('tr');
    for (const h of ['Fraza', 'Słowa/min', 'Zamiar', 'Wykonanie', 'Pauza po']) head.append(el('th', h));
    tbl.append(head);
    for (const u of r.units) {
      const tr = el('tr');
      tr.append(
        el('td', u.text.slice(0, 80)),
        el('td', `${u.wpm ?? 'n/a'}${u.hasNumber ? ' (liczby)' : ''}`),
        el('td', u.intended === 'rise' ? '↑' : u.intended === 'fall' ? '↓' : '—'),
        el('td', `${u.actualLabel}${u.contourMatch === false ? ' ✗' : u.contourMatch ? ' ✓' : ''}`),
        el('td', u.pauseAfterMs === null ? '—' : `${u.pauseAfterMs} ms`)
      );
      tbl.append(tr);
    }
    target.append(tbl);
  }
}

function renderScoreEditor(data, body) {
  const profileId = $('profileSelect').value;
  const rec = data.recordingStatus || {};
  const wrap = el('div', '', 'form-stack');
  wrap.append(el('p', 'Symbole: / pauza krótka · // pauza długa · ↑ antykadencja · ↓ kadencja · *słowo* akcent logiczny · ^ oddech · [intencja]. Propozycja powstaje z reguł lokalnych ($0.00) — popraw ją ręcznie.', 'muted-text'));

  const genreSel = el('select');
  const intentSel = el('select');
  intentSel.append(Object.assign(document.createElement('option'), { value: '', textContent: 'intencja: automatycznie' }));
  const loadGenre = el('button', 'Wczytaj tekst treningowy');
  const top = el('div', '', 'btn-row');
  top.append(genreSel, intentSel, loadGenre);

  const input = el('textarea');
  input.rows = 8;
  input.style.width = '100%';
  input.placeholder = 'Wklej własny tekst (brief, przemówienie) albo wczytaj tekst treningowy…';
  input.value = scoreState.markup;
  input.oninput = () => { scoreState.markup = input.value; };

  const insert = (txt, wrapSel = false) => {
    const s = input.selectionStart ?? input.value.length;
    const e = input.selectionEnd ?? s;
    const piece = wrapSel ? `*${input.value.slice(s, e) || 'słowo'}*` : ` ${txt} `;
    input.setRangeText(piece, s, e, 'end');
    scoreState.markup = input.value;
    input.focus();
  };
  const tools = el('div', '', 'btn-row');
  for (const [label, sym] of [['/ pauza', '/'], ['// długa pauza', '//'], ['↑ antykadencja', '↑'], ['↓ kadencja', '↓'], ['^ oddech', '^']]) {
    const b = el('button', label);
    b.onclick = () => insert(sym);
    tools.append(b);
  }
  const stressBtn = el('button', '*Akcent logiczny*');
  stressBtn.onclick = () => insert('', true);
  const intentBtn = el('button', 'Wstaw intencję zdania');
  intentBtn.onclick = () => insert(`[${intentSel.value || 'informujesz'}]`);
  tools.append(stressBtn, intentBtn);

  const prompter = el('div', '', 'rewrite-card');
  const hints = el('div', '', 'muted-text');
  const preview = async () => {
    const res = await coachApi({ action: 'parse_score', profileId, markup: input.value });
    if (!res.ok) return;
    renderScorePrompter(res.parsed, prompter);
    const st = res.parsed.stats;
    hints.textContent = `Zdania: ${st.sentenceCount} · frazy: ${st.phraseCount} · słowa: ${st.wordCount} · akcenty: ${st.stressedWords} · oddechy: ${st.breaths}`
      + (res.stressHints.length ? ` · akcent wyrazowy: ${res.stressHints.map(h => h.display).join(', ')}` : '');
  };
  const actions = el('div', '', 'btn-row');
  const propose = el('button', 'Zaproponuj partyturę', 'btn-accent');
  propose.onclick = async () => {
    const plain = input.value.replace(/\[[^\]]*\]|\/\/|\/|[↑↓^*]/g, ' ').replace(/\s+/g, ' ').trim();
    const res = await coachApi({ action: 'propose_score', profileId, text: plain, intent: intentSel.value || null });
    if (!res.ok) { showToast(res.reason === 'score_text_required' ? 'Wpisz lub wczytaj tekst.' : `Błąd: ${res.reason}`); return; }
    input.value = res.markup;
    scoreState.markup = res.markup;
    await preview();
  };
  const prev = el('button', 'Podgląd / prompter');
  prev.onclick = () => { void preview(); };
  const title = el('input');
  title.placeholder = 'Tytuł partytury';
  title.value = scoreState.title;
  title.oninput = () => { scoreState.title = title.value; };
  const save = el('button', 'Zapisz w historii');
  actions.append(propose, prev, title, save);

  const history = el('div', '', 'form-stack');
  const renderHistory = (items) => {
    history.replaceChildren(el('div', `Historia partytur (${items.length})`, 'wallet-title'));
    for (const h of items.slice(0, 8)) {
      const row = el('div', '', 'btn-row');
      const lr = h.lastReading ? ` · ostatnie wykonanie: ${h.lastReading.overallWpm ?? 'n/a'} słów/min` : '';
      row.append(el('span', `${h.title} · ${String(h.savedAtUtc).slice(0, 16).replace('T', ' ')} · ${h.stats?.wordCount ?? 0} słów${lr}`));
      const load = el('button', 'Wczytaj');
      load.onclick = async () => {
        const res = await coachApi({ action: 'load_score', profileId, recordId: h.recordId });
        if (!res.ok) return;
        Object.assign(scoreState, { markup: res.markup, title: res.title, genre: res.genre, recordId: h.recordId });
        input.value = res.markup;
        title.value = res.title;
        await preview();
      };
      row.append(load);
      history.append(row);
    }
  };
  save.onclick = async () => {
    const res = await coachApi({ action: 'save_score', profileId, markup: input.value, title: title.value || 'Partytura', genre: genreSel.value, recordId: scoreState.recordId || undefined });
    if (!res.ok) { showToast(res.reason === 'score_empty' ? 'Partytura jest pusta.' : `Nie zapisano: ${res.reason}`); return; }
    scoreState.recordId = res.recordId;
    showToast('Zapisano partyturę w historii treningowej.');
    renderHistory(res.history);
  };

  // Rehearsal: record directly in the exercise view, keep as Before/After, listen and evaluate.
  const consentChk = el('input');
  consentChk.type = 'checkbox';
  consentChk.checked = sdSessionConsent;
  consentChk.onchange = () => changeRecordingConsent(consentChk.checked);
  const consentLbl = el('label', '', 'form-inline');
  consentLbl.append(consentChk, el('span', 'Zgoda na lokalne nagranie wykonania (bez wysyłki, $0.00)'));
  const recRow = el('div', '', 'btn-row');
  const recBtn = el('button', rec.recording ? 'Nagrywanie…' : '● Nagraj wykonanie');
  recBtn.disabled = Boolean(rec.recording);
  recBtn.onclick = async () => {
    if (!consentChk.checked) { showToast('Zaznacz zgodę na nagranie.'); return; }
    const res = await coachApi({ action: 'stream_deck', streamDeckAction: 'start_training', profileId, recordingConsent: true, maxSeconds: 180 });
    if (!res.ok) showToast(`Nie rozpoczęto nagrania: ${res.reason}`);
    void loadView(currentView);
  };
  const stopBtn = el('button', '■ Stop');
  stopBtn.disabled = !rec.recording;
  stopBtn.onclick = async () => {
    await coachApi({ action: 'stream_deck', streamDeckAction: 'stop_recording', profileId });
    void loadView(currentView);
  };
  recRow.append(recBtn, stopBtn);
  const readingOut = el('div', '', 'form-stack');
  const players = el('div', '', 'form-stack');
  const abCompareOut = el('div', '', 'form-stack');
  let activeAbToggle = 'reference';
  const renderTakes = (takes) => {
    players.replaceChildren();
    const audioByTake = {};
    const refRow = el('div', '', 'btn-row');
    const genGuide = el('button', 'Generuj wzorzec rytmu ($0.00)');
    genGuide.onclick = async () => {
      const res = await coachApi({ action: 'generate_score_guide', profileId, markup: input.value });
      if (!res.ok) { showToast(formatCoachError(res.reason || 'score_empty')); return; }
      showToast(`Wygenerowano wzorzec rytmu/kadencji (${res.durationSec} s, $0.00).`);
      renderTakes({ before: res.before, after: res.after, reference: res.reference, referenceKind: res.referenceKind });
    };
    const refFile = document.createElement('input');
    refFile.type = 'file';
    refFile.accept = '.wav,audio/wav';
    refFile.setAttribute('aria-label', 'Wczytaj lokalny wzorzec WAV (np. K1-K2)');
    refFile.onchange = async () => {
      if (!refFile.files?.length) return;
      const f = refFile.files[0];
      if (f.size > 10 * 1024 * 1024) { showToast('Plik wzorca przekracza 10 MB.'); return; }
      const bytes = new Uint8Array(await f.arrayBuffer());
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      const res = await coachApi({ action: 'save_score_reference', profileId, wavBase64: btoa(bin) });
      if (!res.ok) { showToast(formatCoachError(res.reason || 'invalid_reference_audio')); return; }
      showToast('Wczytano lokalny plik wzorca WAV do odsłuchu A/B.');
      renderTakes({ before: res.before, after: res.after, reference: res.reference, referenceKind: res.referenceKind });
    };
    refRow.append(genGuide, refFile);
    if (takes.reference) {
      const refLabel = takes.referenceKind === 'uploaded_wav' ? 'Wzorzec (WAV)' : 'Wzorzec (rytm)';
      const refPlayer = takePlayer(`/coach-score-audio?${new URLSearchParams({ t: token, take: 'reference', profileId, v: String(Date.now()) }).toString()}`, refLabel);
      audioByTake.reference = refPlayer.querySelector('audio');
      refRow.append(refPlayer);
    }
    players.append(refRow);

    for (const [take, label] of [['before', 'Przed'], ['after', 'Po']]) {
      const row = el('div', '', 'btn-row');
      const keep = el('button', `Zachowaj jako ${label}`);
      keep.disabled = Boolean(rec.recording) || !rec.lastTrainingWavPath;
      keep.onclick = async () => {
        const res = await coachApi({ action: 'save_score_take', profileId, take });
        showToast(res.ok ? `Zapisano wykonanie „${label}”.` : `Nie zapisano: ${res.reason}`);
        if (res.ok) renderTakes({ before: res.before, after: res.after, reference: res.reference, referenceKind: res.referenceKind });
      };
      row.append(keep);
      if (takes[take]) {
        const audio = takePlayer(`/coach-score-audio?${new URLSearchParams({ t: token, take, profileId, v: String(Date.now()) }).toString()}`, `Odsłuch ${label}`);
        audioByTake[take] = audio.querySelector('audio');
        const evalBtn = el('button', `Oceń „${label}” ($0.00)`, 'btn-accent');
        evalBtn.onclick = async () => {
          const res = await coachApi({ action: 'evaluate_score_reading', profileId, take, markup: input.value, recordId: scoreState.recordId || undefined });
          if (!res.ok) { showToast(`Nie oceniono: ${res.reason}`); return; }
          scoreState.readings[take] = res.reading;
          readingOut.replaceChildren();
          for (const [t, l] of [['before', 'Przed'], ['after', 'Po']]) {
            if (!scoreState.readings[t]) continue;
            const box = el('div', '', 'rewrite-card');
            box.append(el('div', `Wykonanie „${l}”`, 'wallet-title'));
            const inner = el('div');
            renderScoreReading(scoreState.readings[t], inner);
            box.append(inner);
            readingOut.append(box);
          }
        };
        row.append(audio, evalBtn);
      }
      players.append(row);
    }

    const userTakeKey = takes.after ? 'after' : (takes.before ? 'before' : null);
    const abFirst = takes.reference ? 'reference' : (takes.before ? 'before' : null);
    const abSecond = takes.reference ? userTakeKey : (takes.after ? 'after' : null);
    if (abFirst && abSecond && abFirst !== abSecond) {
      const abRow = el('div', '', 'btn-row');
      const labelFor = k => (k === 'reference' ? 'Wzorzec' : (k === 'before' ? 'Przed' : 'Po'));
      const toggleBtn = el('button', `Przełącz odsłuch A/B (${labelFor(abFirst)} / ${labelFor(abSecond)})`, 'btn-accent');
      toggleBtn.onclick = () => {
        const nextKey = activeAbToggle === abFirst ? abSecond : abFirst;
        activeAbToggle = nextKey;
        for (const [k, aEl] of Object.entries(audioByTake)) {
          if (aEl && k !== nextKey) aEl.pause();
        }
        const targetEl = audioByTake[nextKey];
        if (targetEl) {
          targetEl.currentTime = 0;
          void targetEl.play().catch(() => showToast('Nie można odtworzyć nagrania A/B.'));
          showToast(`Odsłuch A/B: aktywna ścieżka „${labelFor(nextKey)}”.`);
        }
      };
      const cmpBtn = el('button', `Porównaj ${labelFor(abFirst)} vs ${labelFor(abSecond)} ($0.00)`);
      cmpBtn.onclick = async () => {
        const res = await coachApi({ action: 'compare_score_takes', profileId, takeA: abFirst, takeB: abSecond, markup: input.value });
        if (!res.ok) { showToast(formatCoachError(res.reason || 'score_takes_incomplete')); return; }
        abCompareOut.replaceChildren(el('div',
          `${labelFor(abFirst)}: ${res.a.overallWpm ?? 'n/a'} WPM · kadencja ${res.a.contourMatchPct ?? 'n/a'}% · pauza śr. ${res.a.avgPauseMs ?? 'n/a'} ms | `
          + `${labelFor(abSecond)}: ${res.b.overallWpm ?? 'n/a'} WPM · kadencja ${res.b.contourMatchPct ?? 'n/a'}% · pauza śr. ${res.b.avgPauseMs ?? 'n/a'} ms`,
          'tip-box'));
      };
      abRow.append(toggleBtn, cmpBtn);
      players.append(abRow);
    }
  };

  wrap.append(top, input, tools, actions, prompter, hints, consentLbl, recRow, players, abCompareOut, readingOut, history);
  body.append(cardSection('Edytor Partytury — czytaj do kogoś, nie z kartki', wrap));

  void coachApi({ action: 'get_score_editor', profileId }).then((res) => {
    if (!res?.ok) return;
    for (const g of res.genres) genreSel.append(Object.assign(document.createElement('option'), { value: g.id, textContent: g.title }));
    genreSel.append(Object.assign(document.createElement('option'), { value: 'custom', textContent: 'Własny tekst' }));
    genreSel.value = scoreState.genre;
    for (const i of res.intents) intentSel.append(Object.assign(document.createElement('option'), { value: i, textContent: i }));
    genreSel.onchange = () => { scoreState.genre = genreSel.value; };
    loadGenre.onclick = () => {
      const g = res.genres.find(x => x.id === genreSel.value);
      if (!g) return;
      input.value = g.text;
      scoreState.markup = g.text;
      title.value = g.title;
      scoreState.title = g.title;
      scoreState.recordId = null;
    };
    renderHistory(res.history);
    renderTakes(res.takes);
    if (input.value.trim()) void preview();
  }).catch(() => {});
}

// FF-253 / REQ-VC27: phonation onset card (local estimate; text-only mode shows no measurement).
const ONSET_LABELS = { soft: 'miękki', hard: 'twardy', breathy: 'chuchający', mixed: 'mieszany', consonant: 'spółgłoska bezdźwięczna (pominięto)' };
function renderPhonation(data, body) {
  const vc = data.latestReport?.voiceCoach;
  if (!vc) return;
  const box = el('div', '', 'form-stack');
  const ph = vc.objectiveMeasurements?.phonation || null;
  if (vc.status !== 'evaluated' || !ph) {
    box.append(el('div', 'Brak pomiaru akustycznego — atak głosowy ocenia się tylko z nagrania audio.', 'quote-box status-error'));
    body.append(cardSection('Fonacja i atak głosowy', box));
    return;
  }
  box.append(el('p', 'Szacunek lokalny ($0.00) na początkach fraz po pauzie. To wskazówka treningowa, nie diagnoza medyczna.', 'muted-text'));
  const kpis = el('div', '', 'kpi-grid');
  for (const [l, v] of [
    ['Dominujący atak', ph.dominantOnset ? ONSET_LABELS[ph.dominantOnset] : 'za mało fraz (min. 3)'],
    ['Miękki / twardy / chuchający', `${ph.counts.soft} / ${ph.counts.hard} / ${ph.counts.breathy}`],
    ['Narastanie dźwięku (mediana)', ph.onsetRiseMsMedian === null ? 'n/a' : `${ph.onsetRiseMsMedian} ms`],
    ['HNR (szacunek)', ph.hnrDbMedian === null ? 'n/a' : `${ph.hnrDbMedian} dB${ph.roughnessFlag ? ' · szorstko' : ''}`],
    ['Niestabilność F0', ph.f0InstabilityPct === null ? 'n/a' : `${ph.f0InstabilityPct}%`]
  ]) {
    const c = el('div', '', 'kpi-card');
    c.append(el('div', l, 'wallet-title'), el('div', String(v), 'kpi-value'));
    kpis.append(c);
  }
  box.append(kpis);
  const shown = (ph.onsets || []).slice(0, 8).map(o => `${fmtMs(o.tMs)} — ${ONSET_LABELS[o.type] || o.type} (narastanie ${o.riseMs} ms${o.voicingLeadMs >= 30 ? `, szum przed dźwięcznością ${o.voicingLeadMs} ms` : ''})`);
  if (shown.length) box.append(el('div', 'Początki fraz', 'wallet-title'), bulletList(shown, ''));
  const ai = vc.subjectiveObservations?.phonationOnsetAi || [];
  if (ai.length) box.append(el('div', 'Obserwacje AI', 'wallet-title'), bulletList(ai.map(x => `${x.time} — ${ONSET_LABELS[x.type]} · ${x.agreement==='consistent'?'zgodne z pomiarem lokalnym':x.agreement==='disputed'?'rozbieżność z pomiarem, sprawdź fragment':'brak jednoznacznego dopasowania'}`), ''));
  const blocked = vc.subjectiveObservations?.blockedRegisterAdviceCount || 0;
  if (blocked) box.append(el('p', `Odrzucono ${blocked} zaleceń obniżania głosu lub forsowania krtani — rozwijamy modulację w Twoim naturalnym zakresie.`, 'muted-text'));
  body.append(cardSection('Fonacja i atak głosowy', box));
}

const RENDERERS = {
  dashboard: renderDashboard,
  meeting_review: renderMeetingReview,
  voice_coach: (data, body) => { renderVoiceCoach(data, body); renderJournalistProsody(data, body); renderPhonation(data, body); renderStationChecklist(data, body, { compact: true }); },
  executive_coach: renderExecutiveCoach,
  english_coach: renderEnglishCoach,
  polish_coach: renderPolishCoach,
  training_center: (data, body) => {
    // An open diagnosis wizard (checkpoint test) goes first; otherwise the programme leads the view.
    if (voiceWizardOpen) { renderTrainingCenter(data, body); renderVoiceProgram(data, body); renderStationChecklist(data, body); renderScoreEditor(data, body); return; }
    renderVoiceProgram(data, body); renderStationChecklist(data, body); renderTrainingCenter(data, body); renderScoreEditor(data, body);
  },
  progress: (data, body) => { renderProgress(data, body); renderProgramTrend(data, body); },
  audio_library: renderAudioLibrary,
  settings: renderSettings,
  api_usage: renderApiUsage
};

const REPORT_PICKER_VIEWS = new Set([
  'dashboard',
  'meeting_review',
  'voice_coach',
  'executive_coach',
  'english_coach',
  'polish_coach',
  'training_center'
]);

// R2-1: a newly opened view fades in (200 ms); refreshing the same view does not.
let lastShownView = '';

let viewEpoch=0;
async function loadView(view) {
  const epoch=++viewEpoch;
  clipCleanup?.();
  activeAudioEl?.pause();
  activeAudioEl=null;
  currentView = view;
  $('viewTitle').textContent = VIEW_LABELS[view] || view;
  for (const b of $('coachNav').querySelectorAll('button')) {
    b.classList.toggle('active', b.dataset.view === view);
  }
  const body = $('viewBody');
  try {
    const profileId = $('profileSelect').value;
    const data = await coachApi({
      action: 'get_view_data',
      view,
      profileId,
      recordId: selectedRecordId || undefined
    });
    if(epoch!==viewEpoch || profileId!==$("profileSelect").value) return;
    if (data.pendingHandoff && data.pendingHandoff.createdAtUtc !== lastConsumedHandoffTs) {
      lastConsumedHandoffTs = data.pendingHandoff.createdAtUtc;
      if (view !== 'audio_library') {
        void loadView('audio_library');
        return;
      }
    }
    renderWallet(data.wallet);
    try {
      const savedTheme = isEmbedded
        ? localStorage.getItem('ff-coach-embedded-theme')
        : localStorage.getItem('ff-coach-theme');
      if (!savedTheme && !isEmbedded && data.coachSettings?.uiTheme) applyTheme(data.coachSettings.uiTheme);
    } catch {}
    $('isolationBadge').textContent = `Profil chroniony: ${profileId}`;
    body.replaceChildren();
    if (REPORT_PICKER_VIEWS.has(view)) {
      buildReportPicker(data, body);
    }
    const renderer = RENDERERS[view] || renderDashboard;
    renderer(data, body);
    if (view !== lastShownView) {
      lastShownView = view;
      body.classList.remove('view-appear');
      void body.offsetWidth;
      body.classList.add('view-appear');
    }
  } catch (err) {
    if ($('walletBalance').textContent === '—') {
      $('walletReserve').textContent = 'Portfel chwilowo niedostępny';
    }
    body.replaceChildren(cardSection('Nie udało się załadować widoku', el('p', formatCoachError(err.message), 'quote-box status-error')));
  }
}

$('coachNav').addEventListener('click', evt => {
  const btn = evt.target.closest('button[data-view]');
  if (btn) void loadView(btn.dataset.view);
});

$('streamDeckGrid').addEventListener('click', async evt => {
  const btn = evt.target.closest('button[data-sd]');
  if (!btn) return;
  try {
    const res = await coachApi({
      action: 'stream_deck',
      streamDeckAction: btn.dataset.sd,
      profileId: $('profileSelect').value,
      recordingConsent: sdSessionConsent,
      cloudAiAuthorized: sdSessionCloudAi
    });
    if (res.ok) {
      const extra = res.status ? ` (${res.status})` : '';
      showToast(`Stream Deck: ${btn.dataset.sd}${extra}`);
    } else {
      showToast(`Stream Deck wstrzymany: ${formatCoachError(res.reason || 'wymagana zgoda w Settings')}`);
    }
    if (res.routedView) await loadView(res.routedView);
  } catch (err) {
    showToast(`Błąd Stream Deck: ${err.message}`);
  }
});

$('profileSelect').addEventListener('change', () => {
  clipCleanup?.();activeAudioEl?.pause();
  pendingTrainingScenario=null;
  abPracticeByRecord.clear();
  sdSessionConsent=false;
  sdSessionCloudAi=false;
  $('viewBody').replaceChildren();
  selectedRecordId = '';
  void loadView(currentView);
});

// FF-212: always-visible "Coach Recording" indicator with mute/silence and device-loss warnings.
function describeRecordingIndicator(st, nowMs = Date.now()) {
  if (!st?.recording) return null;
  const started = Date.parse(st.startedAtUtc || '');
  const secs = Number.isFinite(started) ? Math.max(0, Math.floor((nowMs - started) / 1000)) : 0;
  const clock = `${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}`;
  const warnings = [];
  if (st.spool?.deviceLost) warnings.push('brak mikrofonu — podłącz słuchawki/mikrofon, nagranie wznowi się samo');
  else if (st.spool?.silent) warnings.push('cisza od dłuższego czasu — sprawdź wyciszenie w Teams lub mikrofonu');
  return { text: `● Coach Recording ${clock}`, warning: warnings.join(' · '), level: warnings.length ? 'warn' : 'rec' };
}

const shownRecoveries = new Set();
async function refreshRecordingIndicator() {
  let badge = document.getElementById('coachRecIndicator');
  if (!badge) {
    badge = el('div', '', 'rec-indicator');
    badge.id = 'coachRecIndicator';
    badge.setAttribute('role', 'status');
    badge.setAttribute('aria-live', 'polite');
    badge.hidden = true;
    document.body.append(badge);
  }
  try {
    const st = await coachApi({ action: 'get_recording_status',profileId:$('profileSelect').value });
    for (const r of st.recoveredRecordings || []) {
      if (r?.outputPath && !shownRecoveries.has(r.outputPath)) {
        shownRecoveries.add(r.outputPath);
        showToast('Odzyskano przerwane nagranie Coach (zapisane w bibliotece audio).');
      }
    }
    const view = describeRecordingIndicator(st);
    badge.hidden = !view;
    if (view) {
      badge.dataset.level = view.level;
      badge.replaceChildren(el('strong', view.text), ...(view.warning ? [el('span', view.warning, 'rec-indicator-warn')] : []));
    }
  } catch {
    // Indicator is best effort; the recording itself is controlled server-side.
  }
}
if (typeof document !== 'undefined' && document.body) {
  void refreshRecordingIndicator();
  setInterval(() => { void refreshRecordingIndicator(); }, 2000);
}

try {
  // Inside FF Assistant the app has one (light) theme; the toggle is only offered standalone.
  const initialTheme = isEmbedded
    ? 'light'
    : (localStorage.getItem('ff-coach-theme') || 'dark');
  applyTheme(initialTheme);
} catch {
  applyTheme(isEmbedded ? 'light' : 'dark');
}

const themeToggleBtn = $('themeToggle');
if (themeToggleBtn) {
  themeToggleBtn.addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
    const next = applyTheme(cur === 'light' ? 'dark' : 'light');
    try {
      if (isEmbedded) localStorage.setItem('ff-coach-embedded-theme', next);
    } catch {}
    if (!isEmbedded) {
      void coachApi({
        action: 'update_coach_settings',
        profileId: $('profileSelect').value,
        uiTheme: next
      }).catch(() => {});
    }
  });
}

if (window.matchMedia?.('(max-width: 720px)').matches) {
  $('sdDetails')?.removeAttribute('open');
}

void loadView('dashboard');

