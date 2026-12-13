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
  audio_library: 'Audio Library',
  settings: 'Settings & Consents',
  api_usage: 'API Usage & $10 Wallet'
};

let currentView = 'dashboard';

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
  if (text) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}

function showToast(msg) {
  const t = $('coachToast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => { t.hidden = true; }, 3800);
}

function renderWallet(wallet) {
  if (!wallet) return;
  $('walletBalance').textContent = `$${Number(wallet.availableForCoachUsd ?? 0).toFixed(2)}`;
  $('walletReserve').textContent = `Rezerwa Live P0: $${Number(wallet.hardFloorReserveUsd ?? 2.5).toFixed(2)} · Dostępne łącznie: $${Number(wallet.availableTotalUsd ?? 0).toFixed(2)}`;
}

function renderViewBody(data) {
  const body = $('viewBody');
  body.replaceChildren();
  const prog = data.progress || {};
  const kpis = el('div', '', 'kpi-grid');

  const cards = [
    ['Raporty w profilu', String(data.reportCount ?? 0)],
    ['Executive średnia (1–5)', prog.overallAvgExecutiveScore ?? 'brak danych'],
    ['Tempo mowy (WPM)', prog.avgPaceWpm ?? 'brak toru audio'],
    ['Dostępne do ćwiczeń', `${data.duePlan?.dueTotalCount ?? 0} (${data.duePlan?.selectedMinutes ?? 0} min)`]
  ];

  for (const [label, val] of cards) {
    const c = el('div', '', 'kpi-card');
    c.append(el('div', label, 'wallet-title'), el('div', String(val), 'kpi-value'));
    kpis.append(c);
  }
  body.append(kpis);

  if (currentView === 'training_center' && data.duePlan?.exercises?.length) {
    const list = el('div');
    for (const ex of data.duePlan.exercises) {
      const item = el('div', `${ex.category} (${ex.estimatedMinutes} min): ${ex.prompt}`, 'kpi-card');
      const doneBtn = el('button', 'Zalicz (jakość 5)');
      doneBtn.onclick = async () => {
        await coachApi({ action: 'review_training_card', profileId: $('profileSelect').value, cardId: ex.cardId, quality: 5 });
        showToast('Zapisano powtórkę SM-2.');
        await loadView(currentView);
      };
      item.append(doneBtn);
      list.append(item);
    }
    body.append(list);
  } else {
    const note = el('p', data.latestReport
      ? `Ostatni raport: ${data.latestReport.reportId} (${data.latestReport.analysisMode}) · Podsumowanie: ${data.latestReport.executiveCoach?.summary || ''}`
      : 'Brak zapisanych raportów w tym profilu. Wybierz lub zaimportuj nagranie po potwierdzeniu zgody.');
    body.append(note);
  }
}

async function loadView(view) {
  currentView = view;
  $('viewTitle').textContent = VIEW_LABELS[view] || view;
  for (const b of $('coachNav').querySelectorAll('button')) {
    b.classList.toggle('active', b.dataset.view === view);
  }
  try {
    const profileId = $('profileSelect').value;
    const data = await coachApi({ action: 'get_view_data', view, profileId });
    renderWallet(data.wallet);
    $('isolationBadge').textContent = `Izolacja AES-GCM: ${profileId}`;
    renderViewBody(data);
  } catch (err) {
    $('viewBody').textContent = `Nie udało się załadować widoku (${err.message}).`;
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
      profileId: $('profileSelect').value
    });
    showToast(`Stream Deck: ${btn.dataset.sd}`);
    if (res.routedView) await loadView(res.routedView);
  } catch (err) {
    showToast(`Błąd Stream Deck: ${err.message}`);
  }
});

$('profileSelect').addEventListener('change', () => void loadView(currentView));
void loadView('dashboard');
