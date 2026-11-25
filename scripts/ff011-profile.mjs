import {execFileSync, spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createInterface as createPromptInterface} from 'node:readline/promises';
import {lstatSync, mkdirSync, rmdirSync, writeFileSync} from 'node:fs';
import {join, win32} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {captureTrialOptions, isEntrypoint, runCaptureTrials, windowsPreflight} from './capture-trials.mjs';
import {createDesktopReader} from '../integration/capture/desktop-reader.mjs';
import {defaultJournalPath} from '../integration/capture/capture-journal.mjs';

const helper = fileURLToPath(new URL('./FirefliesLaunchProfile.ps1', import.meta.url));
const hints = {
  ambiguous_image: 'Nie znaleziono jednej instalacji. Uruchom zaufane Fireflies zwyklym skrotem i ponow miedzy nagraniami.',
  unsupported_image: 'Odmowa startu: obraz Fireflies nie ma obslugiwanej lokalnej sciezki bez przekierowan.',
  untrusted_image: 'Odmowa startu: nie potwierdzono produktu Fireflies i waznego osadzonego podpisu Authenticode.',
  publisher_unavailable: 'Odmowa startu: brak czytelnej nazwy wydawcy z podpisu. Nic nie uruchomiono.',
  publisher_not_confirmed: 'Odmowa startu: nie podano t, aby potwierdzic wydawce. Nic nie uruchomiono.',
  need_user_session: 'Odmowa: uruchom przewodnik w zwyklej sesji Windows, nie jako administrator ani usluga.',
  already_running: 'Fireflies nadal dziala. Nic nie uruchomiono. Ponow miedzy nagraniami po recznym Wyjdz.',
  image_changed: 'Odmowa startu: zmienil sie sprawdzony plik Fireflies. Ponow kontrole instalacji miedzy nagraniami.',
  launch_failed: 'Windows nie uruchomil sprawdzonego pliku Fireflies. Nie wykonano odczytu.',
  launch_unconfirmed: 'Nie potwierdzono nowego procesu Fireflies z wybranymi argumentami. Nie wykonano odczytu; sprawdz, czy aplikacja dziala.',
  profile_unavailable: 'Nie udalo sie sprawdzic instalacji. Wymagane sa dostepne CIM i skrypty dozwolone przez lokalna polityke.',
  operator_cancelled: 'Operator przerwal przewodnik. Nie zamykaj trwajacego nagrania.',
  pending_recovery: 'Wykryto produkcyjny capture-journal.json. Nie zostal otwarty ani zmieniony przez profil. Nie kasuj go; pozostaw odzyskanie zwyklemu FF Assistant.',
  journal_override: 'Odmowa: ustawiono FF_CAPTURE_JOURNAL_DIR. Profil nie zmienia ani nie sprawdza tej lokalizacji. Uzgodnij konfiguracje zwyklego klienta przed proba.',
  storage_unsafe: 'Odmowa: nie potwierdzono bezpiecznego lokalnego katalogu. Wymagane: systemowy LOCALAPPDATA, staly dysk, brak reparse i prywatne uprawnienia zapisu.',
  storage_unavailable: 'Odmowa: nie wykonano kontroli katalogu w Windows PowerShell. Sprawdz dostepnosc skryptu i lokalna polityke; nie omijaj jej.',
  own_recovery_pending: 'Nie potwierdzono posprzatania wlasnej operacji. Pozostaw katalog proby; nie kopiuj dziennika do FF Assistant. Sprawdz stan panelu miedzy nagraniami.',
  report_write_failed: 'Nie zapisano potwierdzonego raportu. Proba nie jest zaliczona.'
};
const refusals = ['ambiguous_image','unsupported_image','untrusted_image','publisher_unavailable','need_user_session','already_running','image_changed','launch_unconfirmed','launch_failed','profile_unavailable'];
const ps = env => join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const oneOf = (value, allowed, fallback) => allowed.includes(value) ? value : fallback;

export function profileEnvironment(env) {
  // defaultJournalPath gives a nonempty override precedence over LOCALAPPDATA. Never silently discard it.
  if (Object.keys(env).some(k => /^FF_CAPTURE_JOURNAL_DIR$/i.test(k) && env[k])) throw Error('journal_override');
  // Keep Windows session locations and policy, not arbitrary API credentials or Electron switches.
  const allowed = /^(?:SystemRoot|windir|SystemDrive|ComSpec|OS|Path|PathExt|TEMP|TMP|AppData|LocalAppData|ProgramData|ProgramFiles(?:\(x86\))?|ProgramW6432|CommonProgramFiles(?:\(x86\))?|CommonProgramW6432|Public|AllUsersProfile|UserProfile|HomeDrive|HomePath|UserName|UserDomain|SessionName|ComputerName|PROCESSOR_ARCHITECTURE|PROCESSOR_ARCHITEW6432|NUMBER_OF_PROCESSORS|PSExecutionPolicyPreference|__PSLockdownPolicy)$/i;
  const canonical = {localappdata:'LOCALAPPDATA', systemroot:'SystemRoot'};
  return Object.fromEntries(Object.keys(env).filter(k => allowed.test(k)).map(k => [canonical[k.toLowerCase()] ?? k, env[k]]));
}

// The helper releases its checked path only after consent, holding the image open through spawn.
// Launch directly, with no inherited guide I/O or job lifetime; never print the private reply.
export function openProfileHost(env, launch = spawn, launchApp = spawn, signal) {
  const child = launch(ps(env),
    ['-NoLogo','-NoProfile','-NonInteractive','-File',helper], {env, windowsHide: true, stdio: ['pipe','pipe','ignore']});
  const rl = createInterface({input: child.stdout, crlfDelay: Infinity});
  const lines = rl[Symbol.asyncIterator]();
  child.on('error', () => rl.close());
  child.stdin.on('error', () => rl.close());
  let app;
  async function reply(command) {
    if (command !== undefined) child.stdin.write(command + '\n');
    let timer;
    try {
      const {value} = await Promise.race([lines.next(), new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('profile_unavailable')), 30000);
      })]);
      if (typeof value !== 'string' || value.length > 4096) throw Error('profile_unavailable');
      return JSON.parse(value);
    } finally { clearTimeout(timer); }
  }
  const alive = () => app && app.exitCode === null && app.signalCode === null;
  return {
    async exchange(command) {
      if (command?.startsWith('check ') && !alive()) return {status:'instance_changed'};
      const msg = await reply(command);
      if (!['candidate','control'].includes(command)) return msg;
      if (msg?.status !== 'approved_image') return {status:oneOf(msg?.status, refusals, 'launch_unconfirmed')};
      if (signal?.aborted) return {status:'operator_cancelled'};
      const image = msg.image;
      if (app || typeof image !== 'string' || !/^[a-z]:\\/i.test(image) || win32.normalize(image) !== image ||
          win32.basename(image).toLowerCase() !== 'fireflies.exe') return {status:'launch_unconfirmed'};
      try {
        app = launchApp(image, command === 'candidate' ? ['--disable-features=CalculateNativeWinOcclusion'] : [],
          {env, cwd:win32.dirname(image), shell:false, detached:true, stdio:'ignore'});
        await once(app, 'spawn'); app.unref();
      } catch { return {status:'launch_failed'}; }
      try {
        const proof = await reply(`started ${app.pid}`);
        if (alive() && proof?.status === 'verified') return proof;
      } catch { /* The app may be running; never retry it. */ }
      return {status:'launch_unconfirmed'};
    },
    close() { child.stdin.end(); rl.close(); child.stdout.destroy(); child.unref(); }
  };
}

export async function runProfile({mode, ask, log, exchange, trial, pending = () => false}) {
  if (!['candidate','control'].includes(mode)) throw Error('invalid_mode');
  const summary = {schema: 1, mode, version: null, launch: 'not_confirmed', outcome: 'profile_unavailable',
    preflight: null, attempted: 0, verifiedRead: false, restore: null, clipboard: null, focus: null, pill: 'not_checked'};
  const done = outcome => Object.assign(summary, {outcome});
  try {
    if (pending()) return done('pending_recovery');
    const id = await exchange();
    if (id?.status !== 'identified') return done(oneOf(id?.status, refusals, 'profile_unavailable'));
    if (typeof id.running !== 'boolean' || typeof id.version !== 'string' || !/^\d{1,5}(?:\.\d{1,5}){3}$/u.test(id.version)) return summary;
    if (typeof id.publisher !== 'string' || !/[\p{L}\p{N}]/u.test(id.publisher) || !/^[\p{L}\p{N} .,&()'-]{1,120}$/u.test(id.publisher)) return done('publisher_unavailable');
    summary.version = id.version;
    if (id.running) log('Fireflies dziala. NIE koncz nagrania na potrzeby testu. Mozesz przerwac i wrocic miedzy nagraniami.');
    log(`Podpis Authenticode: wazny. Wydawca: ${id.publisher}. Wersja: ${id.version}.`);
    const consent = await ask('Czy to wydawca TWOJEJ zaufanej instalacji Fireflies? Sprawdz niezaleznie; jesli nie wiesz, przerwij. Tylko t zezwala na start (Enter = odmowa): ');
    if (consent !== 't') return done(consent == null ? 'operator_cancelled' : 'publisher_not_confirmed');
    if (id.running && await ask('Dopiero MIEDZY nagraniami recznie wybierz Wyjdz/Quit w Fireflies (takze z zasobnika). Po pelnym wyjsciu Enter; k = zakoncz: ') !== '') return done('operator_cancelled');
    if (pending()) return done('pending_recovery');
    const launch = await exchange(mode);
    if (launch?.status !== 'verified' || launch.mode !== mode) return done(oneOf(launch?.status, [...refusals,'operator_cancelled'], 'launch_unconfirmed'));
    summary.launch = mode === 'candidate' ? 'argument_confirmed' : 'no_argument_confirmed';
    log('CIM potwierdzil argumenty nowego procesu glownego. Nie jest to dowod dzialania mechanizmu w aplikacji.');
    const next = await ask('Enter = jedna proba na TESTOWYM nagraniu; u = tylko uzywanie, bez odczytu; k = zakoncz: ');
    if (next !== '') return done(next === 'u' ? 'launch_only' : 'operator_cancelled');
    const report = await trial(async pid => {
      if (!Number.isSafeInteger(pid) || pid <= 0) return false;
      try { return (await exchange(`check ${pid}`))?.status === 'same_instance'; } catch { return false; }
    });
    const row = report.trials[0];
    summary.preflight = typeof report.preflight?.ok === 'boolean' ? report.preflight.ok : null;
    summary.attempted = report.attempted === 1 ? 1 : 0;
    summary.restore = oneOf(row?.restore, ['restored','restored_by_recovery','not_needed','unconfirmed','target_gone','user_changed'], null);
    summary.clipboard = oneOf(row?.clipboard, ['untouched','restored','not_restored','user_changed'], null);
    summary.focus = oneOf(row?.focus, ['unchanged','restored','not_restored'], null);
    summary.pill = oneOf(row?.pill, ['normal','grey','hover','uncertain'], 'not_checked');
    summary.verifiedRead = row?.ok === true && row.verifyOk === true;
    if (report.outcome === 'completed' && report.count === 1 && report.trials.length === 1 && summary.preflight === true &&
        summary.attempted === 1 && summary.verifiedRead && summary.restore === 'restored' &&
        ['unchanged','restored'].includes(summary.focus) && summary.clipboard === 'untouched' && summary.pill === 'normal') return done('single_trial_passed');
    if (row?.code === 'instance_unconfirmed') return done('instance_unconfirmed');
    return done(oneOf(report.outcome, ['instance_unconfirmed','pending_recovery','storage_unsafe','storage_unavailable','preflight_failed','operator_cancelled','pill_grey','pill_hover','operator_check_failed','runner_error'], 'trial_failed'));
  } catch (e) { return done(oneOf(e?.message, ['storage_unsafe','storage_unavailable','pending_recovery','own_recovery_pending'], 'profile_unavailable')); }
}

function checkStorage(env, action, runId) {
  let reply;
  try {
    const args = ['-NoLogo','-NoProfile','-NonInteractive','-File',helper,'-Storage',action];
    if (runId) args.push('-RunId',runId);
    reply = JSON.parse(execFileSync(ps(env), args, {env, encoding:'utf8', windowsHide:true, timeout:8000,
      maxBuffer:4096, stdio:['ignore','pipe','ignore']}));
  } catch { throw Error('storage_unavailable'); }
  if (reply?.status !== 'storage_ok') throw Error(oneOf(reply?.status, ['need_user_session','journal_override'], 'storage_unsafe'));
}

export function profileStorage(env, validate = checkStorage, id = randomUUID()) {
  if (!env.LOCALAPPDATA) throw Error('storage_unsafe');
  const dir = join(env.LOCALAPPDATA, 'FfAssistant-P0');
  const run = 'ff011-run-' + id;
  const privateDir = join(dir, run);
  const production = defaultJournalPath(env);
  let begun = false, owned = false;
  const check = runId => validate(env, 'check', runId);
  const pending = () => {
    check(owned ? id : undefined);
    try { return !!lstatSync(production, {throwIfNoEntry:false}); } catch { throw Error('storage_unsafe'); }
  };
  return {id, dir, run, check, pending, prepare: () => validate(env, 'prepare'),
    begin() {
      if (begun) throw Error('storage_unsafe');
      begun = true;
      if (pending()) throw Error('pending_recovery');
      // Atomic, non-recursive create under a checked parent. A collision never confers ownership.
      try { mkdirSync(privateDir); } catch { throw Error('storage_unsafe'); }
      owned = true;
      validate(env, 'seal', id);
      return {...env, FF_CAPTURE_JOURNAL_DIR:privateDir};
    },
    finish() {
      if (!owned) return 'not_started';
      try {
        check(id);
        rmdirSync(privateDir); // Only an empty directory. Never unlink a journal, even after cancellation.
        owned = false;
        return 'clear';
      } catch (e) { return ['ENOTEMPTY','EEXIST'].includes(e.code) ? 'retained' : 'unchecked'; }
    }};
}

export function saveProfile(dir, report, id = randomUUID()) {
  const name = `ff011-profile-${report.mode}-${id}.json`;
  writeFileSync(join(dir, name), JSON.stringify(report, null, 2) + '\n', {flag:'wx', flush:true});
  return name;
}

export function finishProfile(storage, report, {save = saveProfile, log = console.log, fail = console.error} = {}) {
  report.journal = storage.finish();
  if (report.journal === 'retained' || report.journal === 'unchecked') {
    report.outcome = 'own_recovery_pending';
    fail(`${hints.own_recovery_pending} %LOCALAPPDATA%\\FfAssistant-P0\\${storage.run}; stan=${report.restore ?? 'nieznany'}.`);
  }
  let name;
  try {
    if (report.journal === 'clear' && storage.pending()) report.outcome = 'pending_recovery';
    storage.check();
    name = save(storage.dir, report, storage.id);
  } catch (e) {
    if (hints[report.outcome] && report.outcome !== 'own_recovery_pending') fail(hints[report.outcome]);
    if (['storage_unavailable','storage_unsafe'].includes(e?.message)) fail(hints[e.message]);
    fail(`report_write_failed: ${hints.report_write_failed}`); return 1;
  }
  log('Raport: %LOCALAPPDATA%\\FfAssistant-P0\\' + name);
  log(`Wynik: ${report.outcome}; start=${report.launch}, proby=${report.attempted}, odczyt=${report.verifiedRead}, przywrocenie=${report.restore ?? '-'}, pastylka=${report.pill}.`);
  if (hints[report.outcome] && report.outcome !== 'own_recovery_pending') log(hints[report.outcome]);
  return ['single_trial_passed','launch_only'].includes(report.outcome) ? 0 : ['publisher_not_confirmed','operator_cancelled'].includes(report.outcome) ? 130 : 1;
}

export function runProfileTrial({storage, profileGuard, ask, signal, log, makeReader = createDesktopReader, preflight = windowsPreflight}) {
  const options = captureTrialOptions(['--no-visual'], storage.begin());
  log('Katalog tej proby: %LOCALAPPDATA%\\FfAssistant-P0\\' + storage.run);
  return runCaptureTrials({...options, profileGuard, signal, ask,
    reader:makeReader({env:options.env, preserveUnrestored:true}), probe:() => preflight(options.env, signal),
    hasPendingJournal:storage.pending, log:line => { if (line.startsWith('Preflight:')) log(line); }, save:() => {}});
}

async function main() {
  if (process.platform !== 'win32') { console.error('Odmowa: profil wymaga Windows.'); return 2; }
  if (process.argv.length !== 2) { console.error('Odmowa: uruchom PROFIL-FIREFLIES.cmd bez parametrow.'); return 2; }
  if (!process.stdin.isTTY || !process.stdout.isTTY) { console.error('Odmowa: wejscie i wyjscie musza byc interaktywna konsola Windows, bez przekierowania.'); return 2; }
  const env = profileEnvironment(process.env);
  const storage = profileStorage(env);
  const rl = createPromptInterface({input: process.stdin, output: process.stdout});
  const stop = new AbortController();
  const cancel = () => { stop.abort(); rl.close(); };
  rl.on('SIGINT', cancel); rl.on('close', () => stop.abort()); process.on('SIGINT', cancel);
  const ask = async msg => {
    // Do not replay a line entered during capture as the later visual rating.
    try { return (await rl.question(msg, {signal:stop.signal})).trim().toLowerCase(); } catch { return undefined; }
  };
  let host;
  try {
    console.log('FF-011: nie przerywaj nagrania. Tylko MIEDZY nagraniami zamknij inne klienty FF Assistant i inne przewodniki. Nie uruchamiaj ich do konca proby.');
    const choice = await ask('Enter = kandydat z flaga; b = kontrola bez flagi (osobna sesja); k = zakoncz: ');
    if (!['','b'].includes(choice)) { console.log('Nie wybrano profilu. Nic nie uruchomiono.'); return 130; }
    const mode = choice === '' ? 'candidate' : 'control';
    storage.prepare();
    const exchange = cmd => (host ??= openProfileHost(env, spawn, spawn, stop.signal)).exchange(cmd);
    const report = await runProfile({mode, ask, log: console.log, exchange, pending:storage.pending,
      trial:profileGuard => runProfileTrial({storage, profileGuard, signal:stop.signal, ask, log:console.log})});
    return finishProfile(storage, report);
  } finally { host?.close(); rl.close(); process.removeListener('SIGINT', cancel); }
}

if (isEntrypoint(import.meta.url)) {
  try { process.exitCode = await main(); }
  catch (e) { console.error(Object.hasOwn(hints, e?.message) ? hints[e.message] : 'Nie zakonczono przewodnika.'); console.error('Brak potwierdzonego raportu.'); process.exitCode = 1; }
}
