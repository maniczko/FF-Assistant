const $ = id => document.getElementById(id);
const token = location.hash.slice(1) || sessionStorage.getItem('ff-session') || '';
if (token) sessionStorage.setItem('ff-session', token);
if (location.hash) history.replaceState(null, '', '/coach-ui');

const VIEW_LABELS = {
  dashboard: 'Dashboard',
  meeting_review: 'Meeting Review',
  voice_coach: 'Voice Coach',
  executive_coach: 'Executive Coach',
  english_coach: 'English Coach',
  polish_coach: 'Polish Coach',
  training_center: 'Training Center (SM-2)',
  progress: 'Progress Tracker',
  audio_library: 'Audio Library & Import',
  settings: 'Settings & Consents',
  api_usage: 'API Usage & $10 Wallet'
};

let currentView = 'dashboard';
let selectedRecordId = '';
let sdSessionConsent = false;
let sdSessionCloudAi = false;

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
  if (text !== '' && text !== null && text !== undefined) node.textContent = text;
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
  $('walletReserve').textContent = `Rezerwa Live P0: $${Number(wallet.hardFloorReserveUsd ?? 2.5).toFixed(2)} · Łącznie: $${Number(wallet.availableTotalUsd ?? 0).toFixed(2)}${pausedTxt}`;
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
  bar.append(sel);
  body.append(bar);
}

function renderDashboard(data, body) {
  const prog = data.progress || {};
  const rep = data.latestReport;
  const kpis = el('div', '', 'kpi-grid');
  const voicePitch = rep?.voiceCoach?.objectiveMeasurements?.pitchMeanHz;

  const cards = [
    ['Raporty w profilu', String(data.reportCount ?? 0)],
    ['Executive średnia (1–5)', prog.overallAvgExecutiveScore ?? 'brak danych'],
    ['Wysokość głosu (DSP F0)', voicePitch ? `${voicePitch} Hz` : 'brak audio'],
    ['Do ćwiczeń SM-2', `${data.duePlan?.dueTotalCount ?? 0} (${data.duePlan?.selectedMinutes ?? 0} min)`]
  ];
  for (const [label, val] of cards) {
    const c = el('div', '', 'kpi-card');
    c.append(el('div', label, 'wallet-title'), el('div', String(val), 'kpi-value'));
    kpis.append(c);
  }
  body.append(kpis);

  if (!rep) {
    body.append(cardSection('Brak raportów w profilu', el('p', 'Przejdź do Audio Library & Import, aby przeanalizować lokalne nagranie lub transkrypcję.', 'muted-text')));
    return;
  }
  body.append(cardSection('Podsumowanie najnowszego spotkania', el('p', rep.executiveCoach?.summary || 'Brak podsumowania.')));
  body.append(cardSection('3 priorytety rozwojowe', bulletList(rep.postMeetingSummary?.topImprovements, 'Brak zapisanych priorytetów.')));
  body.append(cardSection('3 konkretne działania po spotkaniu', bulletList(rep.postMeetingSummary?.topActions, 'Brak akcji.')));
  if (rep.postMeetingSummary?.nextDayDrill) {
    body.append(cardSection('Ćwiczenie na kolejny dzień (5 min)', el('p', rep.postMeetingSummary.nextDayDrill)));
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
  body.append(cardSection('Opcjonalna synchronizacja podsumowania z Notion (FF-221)', box));
}

function renderMeetingReview(data, body) {
  const rep = data.latestReport;
  if (!rep) {
    body.append(cardSection('Brak raportów', el('p', 'Brak danych w tym profilu.', 'muted-text')));
    return;
  }
  const perf = rep.meetingPerformanceCoach || {};
  body.append(cardSection('Przegląd spotkania',
    el('p', `Raport: ${rep.reportId} · Tryb: ${rep.analysisMode} · Skala: ${rep.rubricScale}`),
    el('p', rep.executiveCoach?.summary || ''),
    el('p', `Ocena spotkania: ${perf.overallScore ?? 'brak'}/5 · Szacowany koszt strat czasu (140 PLN/h): ${perf.estimatedWasteCostPln ?? 0} PLN`, 'muted-text')
  ));
  body.append(cardSection('Działania i ustalenia', bulletList(rep.postMeetingSummary?.topActions, 'Brak listy działań.')));
  buildNotionSyncSection(data, body);
}

function renderVoiceCoach(data, body) {
  const vc = data.latestReport?.voiceCoach;
  if (!vc || vc.status !== 'evaluated') {
    body.append(cardSection('Voice Coach niedostępny', el('p', `Powód: ${vc?.unavailableReason || 'brak toru audio (tryb tekstowy/PDF)'}. System nie generuje ocen akustycznych bez audio.`, 'muted-text')));
    return;
  }
  const obj = vc.objectiveMeasurements || {};
  const subj = vc.subjectiveObservations || {};
  const objGrid = el('div', '', 'kpi-grid');
  for (const [lbl, val] of [
    ['Średnia F0 (Hz)', obj.pitchMeanHz ?? 'n/a'],
    ['Zmienność F0 (Hz)', obj.pitchStdDevHz ?? 'n/a'],
    ['Śr. pauza (ms)', obj.avgPauseMs ?? 'n/a'],
    ['Dynamika (dB)', obj.dynamicRangeDb ?? 'n/a'],
    ['Tempo (WPM)', obj.paceWpm ? Math.round(obj.paceWpm) : 'n/a']
  ]) {
    const c = el('div', '', 'kpi-card');
    c.append(el('div', lbl, 'wallet-title'), el('div', String(val), 'kpi-value'));
    objGrid.append(c);
  }
  body.append(cardSection('Pomiary obiektywne DSP (lokalne $0.00)', objGrid));
  body.append(cardSection('Ocena AI emisji głosu (skala 1–5)',
    el('p', `Dykcja: ${subj.dictionScore ?? 'n/a'}/5 · Intonacja: ${subj.intonationScore ?? 'n/a'}/5 · Energia końcówek: ${subj.sentenceEndingsQualityScore ?? 'n/a'}/5`),
    bulletList(subj.notes, 'Brak szczegółowych uwag audio.')
  ));
}

function renderExecutiveCoach(data, body) {
  const ex = data.latestReport?.executiveCoach;
  if (!ex) {
    body.append(cardSection('Executive Coach', el('p', 'Brak raportu Executive.', 'muted-text')));
    return;
  }
  body.append(cardSection(`Executive Presence (ocena ${ex.overallScore ?? 'n/a'}/5)`,
    el('p', ex.summary || ''),
    el('p', `Techniki: ${(ex.frameworksUsed || []).join(', ') || 'BLUF'}`, 'muted-text')
  ));
  const rwContainer = el('div');
  const rewrites = ex.rewrites || [];
  if (!rewrites.length) {
    rwContainer.append(el('p', 'Brak zweryfikowanych przepisanych cytatów w tym raporcie.', 'muted-text'));
  }
  for (const rw of rewrites) {
    const card = el('div', '', 'rewrite-card');
    const hdr = el('div', `Technika: ${rw.framework || 'BLUF'}${rw.timestampMs !== null && rw.timestampMs !== undefined ? ` · ${Math.round(rw.timestampMs / 1000)}s` : ''}`, 'wallet-title');
    const cols = el('div', '', 'rewrite-cols');
    cols.append(
      el('div', `Oryginał: "${rw.originalUtterance}"`, 'quote-box'),
      el('div', `Wersja Executive: "${rw.improvedExecutiveVersion}"`, 'quote-box after')
    );
    card.append(hdr, cols);
    if (rw.rationale) card.append(el('p', rw.rationale, 'muted-text'));
    rwContainer.append(card);
  }
  body.append(cardSection(`Konkretne przykłady z nagrania (${rewrites.length})`, rwContainer));
}

function renderEnglishCoach(data, body) {
  const en = data.latestReport?.englishCoach;
  if (!en || en.status !== 'evaluated') {
    body.append(cardSection('English Coach', el('p', 'W tym spotkaniu nie wykryto błędów anglojęzycznych lub nagranie było po polsku.', 'muted-text')));
    return;
  }
  const items = en.items || [];
  const box = el('div');
  if (!items.length) box.append(el('p', en.noteNationalAccent || 'Brak wykrytych błędów językowych.', 'muted-text'));
  for (const it of items) {
    const card = el('div', '', 'rewrite-card');
    card.append(
      el('div', it.grammarRule || 'Business English', 'wallet-title'),
      el('p', `Oryginał: ${it.originalUtterance}`),
      el('p', `Poprawnie: ${it.correctedVersion}`),
      el('p', `Profesjonalnie: ${it.professionalVersion}`),
      el('p', `Executive: ${it.executiveVersion}`),
      el('p', `Wyjaśnienie: ${it.errorExplanation}`, 'muted-text'),
      el('p', `Ćwiczenie: ${it.drillExercise}`, 'muted-text')
    );
    box.append(card);
  }
  body.append(cardSection('English Coach (8-polowa poprawa)', box));
}

function renderPolishCoach(data, body) {
  const pl = data.latestReport?.polishCoach;
  if (!pl || pl.status === 'not_applicable') {
    body.append(cardSection('Polish Coach', el('p', 'Brak oceny polszczyzny dla tego nagrania.', 'muted-text')));
    return;
  }
  body.append(cardSection(`Polish Coach (ocena ${pl.overallScore ?? 'n/a'}/5)`,
    el('p', `Dykcja: ${pl.dictionScore ?? 'n/a'}/5 · Klarowność: ${pl.clarityScore ?? 'n/a'}/5 · Korpomowa: ${pl.corpSpeakCount ?? 0}`),
    bulletList(pl.observations, 'Brak obserwacji.')
  ));
}

function renderTrainingCenter(data, body) {
  const due = data.duePlan || { dueTotalCount: 0, selectedMinutes: 0, exercises: [] };
  const wrap = el('div');
  wrap.append(el('p', `Zaplanowane na dziś: ${due.exercises.length} z ${due.dueTotalCount} zaległych ćwiczeń (${due.selectedMinutes} min, SM-2).`, 'muted-text'));
  if (!due.exercises.length) {
    wrap.append(el('p', 'Wszystkie dzisiejsze ćwiczenia wykonane!'));
  }
  for (const ex of due.exercises) {
    const card = el('div', '', 'rewrite-card');
    card.append(
      el('div', `${ex.category} · ${ex.estimatedMinutes} min · interwał: ${ex.intervalDays || 0} d`, 'wallet-title'),
      el('p', ex.prompt)
    );
    if (ex.referenceAnswer) card.append(el('p', `Wzorzec: ${ex.referenceAnswer}`, 'muted-text'));
    const btnRow = el('div', '', 'btn-row');
    for (const [label, q] of [['Powtórz (1)', 1], ['Trudne (3)', 3], ['Dobrze (4)', 4], ['Łatwo (5)', 5]]) {
      const b = el('button', label, q >= 4 ? 'btn-accent' : '');
      b.onclick = async () => {
        await coachApi({ action: 'review_training_card', profileId: $('profileSelect').value, cardId: ex.cardId, quality: q });
        showToast(`Zapisano ocenę SM-2 (${q}/5).`);
        void loadView(currentView);
      };
      btnRow.append(b);
    }
    card.append(btnRow);
    wrap.append(card);
  }
  body.append(cardSection('Codzienny plan treningowy (5–15 min)', wrap));
}

function renderProgress(data, body) {
  const p = data.progress || {};
  const kpis = el('div', '', 'kpi-grid');
  for (const [lbl, val] of [
    ['Średnia tygodniowa', p.weeklyAvgExecutiveScore ?? 'n/a'],
    ['Średnia miesięczna', p.monthlyAvgExecutiveScore ?? 'n/a'],
    ['Zmiana trendu', p.executiveTrendDelta !== null && p.executiveTrendDelta !== undefined ? `${p.executiveTrendDelta >= 0 ? '+' : ''}${p.executiveTrendDelta}` : 'min. 2 raporty'],
    ['Szac. koszt strat', `${p.estimatedTotalWasteCostPln ?? 0} PLN`]
  ]) {
    const c = el('div', '', 'kpi-card');
    c.append(el('div', lbl, 'wallet-title'), el('div', String(val), 'kpi-value'));
    kpis.append(c);
  }
  body.append(cardSection('Postępy w czasie (izolowane per profil)', kpis));
  body.append(cardSection('Najczęstsze obszary rozwojowe',
    bulletList((p.recurringImprovements || []).map(x => `${x.area} (${x.count}x)`), 'Brak powtarzających się wzorców.')
  ));
}

function renderAudioLibrary(data, body) {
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
  for (const [val, txt] of [['auto', 'Automatycznie (MP3+Tekst jeśli dostępne, inaczej tekst)'], ['text_only', 'Tylko tekst (gpt-6.1-terra, najtańsze)']]) {
    const o = el('option', txt); o.value = val; modePicker.append(o);
  }
  const ffRecChk = el('input'); ffRecChk.type = 'checkbox';
  const ffAiChk = el('input'); ffAiChk.type = 'checkbox';
  const ffEstBox = el('div', 'Wybierz spotkanie z listy poniżej, aby oszacować koszt.', 'quote-box');
  const ffSelectedBox = el('div', '', 'rewrite-card');
  ffSelectedBox.hidden = true;

  const ffActionRow = el('div', '', 'btn-row');
  const ffEstBtn = el('button', 'Estymuj koszt spotkania');
  const ffRunBtn = el('button', 'Analizuj wybrane spotkanie', 'btn-accent');
  ffActionRow.append(ffEstBtn, ffRunBtn);

  const spkLabel = el('label', 'Twój mówca (wycięcie tylko Twoich minut):'); spkLabel.append(spkPicker);
  const modeLabel = el('label', 'Tryb analizy:'); modeLabel.append(modePicker);
  const c1 = el('label', '', 'form-inline'); c1.append(ffRecChk, el('span', 'Mam zgodę na nagrywanie/przetwarzanie w wybranym profilu'));
  const c2 = el('label', '', 'form-inline'); c2.append(ffAiChk, el('span', 'Zezwalam na wysyłkę do chmury OpenAI'));
  const pickedTitle = el('div', '', 'wallet-title');
  ffSelectedBox.append(pickedTitle, spkLabel, modeLabel, c1, c2, ffActionRow, ffEstBox);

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
      const tr = el('tr');
      const pickBtn = el('button', s.analyzedRecordId ? 'Ponów' : 'Wybierz', s.driveMp3 && s.isNewUnanalyzed ? 'btn-accent' : '');
      pickBtn.onclick = () => {
        pickedSession = s;
        ffSelectedBox.hidden = false;
        pickedTitle.textContent = `Wybrano: ${s.title} (${s.durationMinutes} min, ${s.sentenceCount} zdań)`;
        spkPicker.replaceChildren();
        const entries = Object.entries(s.speakerSeconds || {});
        for (const [name, sec] of (entries.length ? entries : [['Speaker 1', s.durationMinutes * 60]])) {
          const o = el('option', `${name} (${(sec / 60).toFixed(1)} min)`);
          o.value = name;
          spkPicker.append(o);
        }
        ffEstBox.textContent = 'Zaznacz zgody i kliknij „Estymuj koszt spotkania” lub uruchom analizę.';
      };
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
      tr.append(
        el('td', String(s.dateIso || '').slice(0, 16).replace('T', ' ')),
        el('td', s.title),
        el('td', `${s.durationMinutes} min`),
        el('td', s.driveMp3 ? `MP3 (${s.driveMp3.sizeMiB} MB) + Zdania` : 'Take Notes (Tylko tekst)'),
        el('td', s.analyzedRecordId ? `Raport (${s.analyzedScore ?? '?'}/5)` : 'Nowe'),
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
    const spkSec = pickedSession.speakerSeconds?.[spkPicker.value] || (pickedSession.durationMinutes * 60 * 0.35);
    const hasAudio = Boolean(pickedSession.driveMp3) && modePicker.value !== 'text_only';
    try {
      const res = await coachApi({
        action: 'estimate_cost',
        profileId: $('profileSelect').value,
        modelId: hasAudio ? 'gpt-6.3-astra' : 'gpt-6.1-terra',
        audioMinutes: hasAudio ? pickedSession.durationMinutes : 0,
        speechRatio: hasAudio ? Math.min(1, Math.max(0.05, spkSec / Math.max(30, pickedSession.durationMinutes * 60))) : 1,
        textInputTokens: Math.max(500, pickedSession.sentenceCount * 24)
      });
      const e = res.estimate;
      ffEstBox.textContent = `Wycięcie mówcy: ~${(spkSec / 60).toFixed(1)} min · Szacunek: $${e.selectedUsd.toFixed(4)} (Batch+VAD) | Full Sync: $${e.fullSyncUsd.toFixed(4)}`;
    } catch (err) {
      ffEstBox.textContent = `Błąd estymacji: ${err.message}`;
    }
  };

  ffRunBtn.onclick = async () => {
    if (!pickedSession) return;
    ffRunBtn.disabled = true;
    ffEstBox.textContent = 'Przetwarzanie spotkania (pobieranie + DSP + AI)...';
    try {
      const res = await coachApi({
        action: 'analyze_fireflies_session',
        profileId: $('profileSelect').value,
        transcriptId: pickedSession.id,
        driveFileId: pickedSession.driveMp3?.id || null,
        userSpeaker: spkPicker.value || 'Speaker 1',
        mode: modePicker.value === 'text_only' ? 'text_only' : 'audio_plus_transcript',
        recordingConsent: ffRecChk.checked,
        cloudAiAuthorized: ffAiChk.checked
      });
      if (res.result?.status === 'completed') {
        selectedRecordId = '';
        showToast('Raport spotkania wygenerowany i zapisany w Vault!');
        void loadView('dashboard');
      } else {
        ffEstBox.textContent = `Wstrzymano: ${res.result?.reason || res.result?.status}`;
      }
    } catch (err) {
      ffEstBox.textContent = `Błąd analizy: ${err.message}`;
    } finally {
      ffRunBtn.disabled = false;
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

  // 2. Local File Manual Import
  const form = el('div', '', 'form-stack');
  const pathInput = el('input');
  pathInput.placeholder = 'Np. C:\\nagrania\\spotkanie.mp3 (lub zostaw puste dla tekstu)';
  const speakerInput = el('input');
  speakerInput.value = 'Iwo';
  const langSelect = el('select');
  langSelect.append(el('option', 'Polski (pl)'), el('option', 'English (en)'));
  langSelect.options[0].value = 'pl';
  langSelect.options[1].value = 'en';
  const textArea = el('textarea');
  textArea.rows = 4;
  textArea.placeholder = 'Opcjonalna transkrypcja spotkania / notatki do analizy...';

  const recChk = el('input'); recChk.type = 'checkbox';
  const aiChk = el('input'); aiChk.type = 'checkbox';
  const recLbl = el('label', '', 'form-inline'); recLbl.append(recChk, el('span', 'Mam zgodę na nagrywanie i analizę lokalną'));
  const aiLbl = el('label', '', 'form-inline'); aiLbl.append(aiChk, el('span', 'Zezwalam na wysyłkę do chmury OpenAI'));

  const fpLabel = el('label', 'Ścieżka do pliku audio/wideo (.wav/.mp3/.m4a/.mp4):'); fpLabel.append(pathInput);
  const spLabel = el('label', 'Twój mówca:'); spLabel.append(speakerInput);
  const lnLabel = el('label', 'Język główny:'); lnLabel.append(langSelect);
  const txLabel = el('label', 'Transkrypcja (opcjonalnie):'); txLabel.append(textArea);

  const estBox = el('div', '', 'quote-box');
  estBox.textContent = 'Kliknij „Estymuj koszt”, aby porównać Full vs VAD vs Batch przed wysłaniem.';

  const estBtn = el('button', 'Estymuj koszt przed wysłką');
  estBtn.onclick = async () => {
    try {
      const res = await coachApi({
        action: 'estimate_cost',
        profileId: $('profileSelect').value,
        filePath: pathInput.value.trim() || null,
        textInputTokens: Math.max(300, Math.round(textArea.value.length / 4))
      });
      const e = res.estimate;
      estBox.textContent = `Full Sync: $${e.fullSyncUsd.toFixed(4)} · Z VAD: $${e.vadSyncUsd.toFixed(4)} · Batch+VAD (-50%): $${e.batchWithVadUsd.toFixed(4)} (Wybrano: $${e.selectedUsd.toFixed(4)})`;
    } catch (err) {
      estBox.textContent = `Błąd estymacji: ${err.message}`;
    }
  };

  const runBtn = el('button', 'Uruchom analizę (z bramką zgód i budżetu)', 'btn-accent');
  runBtn.onclick = async () => {
    try {
      const res = await coachApi({
        action: 'analyze_local_file',
        profileId: $('profileSelect').value,
        filePath: pathInput.value.trim() || null,
        transcriptText: textArea.value,
        userSpeaker: speakerInput.value.trim() || 'Iwo',
        language: langSelect.value,
        recordingConsent: recChk.checked,
        cloudAiAuthorized: aiChk.checked
      });
      if (res.result?.status === 'completed') {
        selectedRecordId = '';
        showToast('Analiza zakończona i zapisana w Vault.');
        void loadView('dashboard');
      } else {
        showToast(`Wstrzymano: ${res.result?.reason || res.result?.status}`);
      }
    } catch (err) {
      showToast(`Błąd analizy: ${err.message}`);
    }
  };

  const row = el('div', '', 'btn-row');
  row.append(estBtn, runBtn);
  form.append(fpLabel, spLabel, lnLabel, txLabel, recLbl, aiLbl, row, estBox);
  body.append(cardSection('Import pliku lokalnego i pre-estymator', form));
}

function renderSettings(data, body) {
  body.append(cardSection('Bezpieczeństwo, izolacja i RODO',
    el('p', `Aktywny profil izolacji: ${data.profileId}`),
    bulletList([
      'Szyfrowanie AES-256-GCM z osobnym kluczem HKDF per organizacja (OneDynamics / Alfavox / Prywatne).',
      'OpenAI Responses API z parametrem store: false oraz retencją plików tymczasowych 0/7 dni.',
      'Blokada eksportu danych służbowych (OneDynamics/Alfavox) do prywatnych dysków i Notion bez zgody.',
      'Ochrona portfela: rezerwa $2.50 zastrzeżona dla Live Assistant P0, automatyczny backfill 151 MP3 z Drive wyłączony.'
    ], '')
  ));

  const sdBox = el('div', '', 'form-stack');
  const recToggle = el('input'); recToggle.type = 'checkbox'; recToggle.checked = sdSessionConsent;
  const aiToggle = el('input'); aiToggle.type = 'checkbox'; aiToggle.checked = sdSessionCloudAi;
  recToggle.onchange = () => { sdSessionConsent = recToggle.checked; };
  aiToggle.onchange = () => { sdSessionCloudAi = aiToggle.checked; };
  const l1 = el('label', '', 'form-inline'); l1.append(recToggle, el('span', 'Zgoda na nagrywanie mikrofonu / analizę w tej sesji (Stream Deck w panelu bocznym)'));
  const l2 = el('label', '', 'form-inline'); l2.append(aiToggle, el('span', 'Zgoda na wysyłkę do OpenAI przy akcjach Stream Deck w tej sesji'));
  const recState = data.recordingStatus?.recording
    ? `Aktywne nagrywanie (profil: ${data.recordingStatus.activeProfileId})`
    : (data.recordingStatus?.lastTrainingWavPath ? `Ostatnie nagranie gotowe: ${data.recordingStatus.lastTrainingWavPath}` : 'Brak aktywnego nagrania treningowego.');
  const cliCmd = `powershell -NoLogo -NoProfile -ExecutionPolicy Bypass -File "C:\\workspace\\FF-Coach-work\\scripts\\Invoke-CoachStreamDeck.ps1" -Action start_daily_drill -Profile ${data.profileId}`;
  const cliBox = el('pre', `Komenda dla Elgato Stream Deck MK.2 (System -> Open):\n${cliCmd}\n\nDostępne -Action: start_training | stop_recording | analyze_last_meeting | analyze_last_utterance | show_top_feedback | start_daily_drill\n(Dla nagrywania/analizy dopisz: -Consent -CloudAiAuthorized)`, 'quote-box');
  cliBox.style.whiteSpace = 'pre-wrap';
  sdBox.append(el('p', `Stan mikrofonu WASAPI: ${recState}`, 'muted-text'), l1, l2, cliBox);
  body.append(cardSection('Elgato Stream Deck MK.2 i mikrofon WASAPI (FF-225 / FF-212)', sdBox));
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

  body.append(cardSection('Stan współdzielonego portfela $10 USD',
    el('p', `Początkowy + dopłaty: $${Number(w.initialUsd ?? 10).toFixed(4)} · Wydane Coach: $${Number(w.spentUsd ?? 0).toFixed(4)} · Wydane Live P0: $${Number(w.liveSpentUsd ?? 0).toFixed(4)}`),
    el('p', `Zarezerwowane w locie: $${Number(w.heldUsd ?? 0).toFixed(4)} · Pozostały limit PoC ($2.00): $${Number(w.pocRemainingUsd ?? 2).toFixed(4)}`)
  ));
  body.append(cardSection('Katalog modeli i stawek OpenAI', tbl));
}

const RENDERERS = {
  dashboard: renderDashboard,
  meeting_review: renderMeetingReview,
  voice_coach: renderVoiceCoach,
  executive_coach: renderExecutiveCoach,
  english_coach: renderEnglishCoach,
  polish_coach: renderPolishCoach,
  training_center: renderTrainingCenter,
  progress: renderProgress,
  audio_library: renderAudioLibrary,
  settings: renderSettings,
  api_usage: renderApiUsage
};

async function loadView(view) {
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
    renderWallet(data.wallet);
    $('isolationBadge').textContent = `Izolacja AES-GCM: ${profileId}`;
    body.replaceChildren();
    buildReportPicker(data, body);
    const renderer = RENDERERS[view] || renderDashboard;
    renderer(data, body);
  } catch (err) {
    body.textContent = `Nie udało się załadować widoku (${err.message}).`;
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
      showToast(`Stream Deck wstrzymany: ${res.reason || 'wymagana zgoda w Settings'}`);
    }
    if (res.routedView) await loadView(res.routedView);
  } catch (err) {
    showToast(`Błąd Stream Deck: ${err.message}`);
  }
});

$('profileSelect').addEventListener('change', () => {
  selectedRecordId = '';
  void loadView(currentView);
});
void loadView('dashboard');
