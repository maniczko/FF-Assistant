/**
 * Write-ahead journal for Fireflies UI changes made by the capture worker.
 *
 * The worker announces every UI mutation (expand panel, switch tab) and waits
 * for the host to persist this journal BEFORE it touches Fireflies. If the
 * worker is killed (timeout, cancellation, crash) the host still knows exactly
 * what was changed and can run a separate restore process. If the host itself
 * dies, the journal survives and recovery runs on the next start.
 *
 * Privacy: the journal holds only UI identifiers and states. It never holds
 * transcript text, clipboard contents, window titles or user names.
 */
import {mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';

export const JOURNAL_VERSION = 1;
const ID = /^-?\d+(?:\.-?\d+){0,15}$/;
const OP = /^[a-f0-9]{32}$/;
const PANEL = new Set(['expanded', 'collapsed']);
const TAB = new Set(['transcript', 'other', 'none']);
const ACTIONS = new Set(['expand', 'select_transcript']);

export function defaultJournalPath(env = process.env) {
  const base = env.FF_CAPTURE_JOURNAL_DIR || env.LOCALAPPDATA || env.HOME || '.';
  const folder = env.FF_CAPTURE_JOURNAL_DIR ? base : join(base, 'FfAssistant-P0');
  return join(folder, 'capture-journal.json');
}

function validState(s) {
  return !!s && typeof s === 'object' && PANEL.has(s.panel) && TAB.has(s.tab) &&
    (s.tabName === undefined || s.tabName === null || (typeof s.tabName === 'string' && s.tabName.length <= 40 && !s.tabName.includes('\0')));
}

function cleanState(s) {
  return {panel: s.panel, tab: s.tab, tabName: typeof s.tabName === 'string' ? s.tabName : null};
}

export function validTarget(t) {
  return !!t && typeof t === 'object' && Number.isSafeInteger(t.pid) && t.pid > 0 &&
    typeof t.windowId === 'string' && ID.test(t.windowId) &&
    typeof t.recordingId === 'string' && ID.test(t.recordingId);
}

/** Validate and normalise a journal entry. Returns null for anything unexpected. */
export function normaliseEntry(entry) {
  if (!entry || typeof entry !== 'object' || entry.version !== JOURNAL_VERSION) return null;
  if (!OP.test(entry.op ?? '') || !validTarget(entry.target) || !validState(entry.before) || !validState(entry.expect)) return null;
  if (!Array.isArray(entry.actions) || entry.actions.length > 4 || entry.actions.some(a => !ACTIONS.has(a))) return null;
  if (!Number.isSafeInteger(entry.createdAt) || !Number.isSafeInteger(entry.updatedAt)) return null;
  return {
    version: JOURNAL_VERSION,
    op: entry.op,
    target: {pid: entry.target.pid, windowId: entry.target.windowId, recordingId: entry.target.recordingId},
    before: cleanState(entry.before),
    expect: cleanState(entry.expect),
    actions: [...entry.actions],
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt
  };
}

export function createCaptureJournal({path = defaultJournalPath(), now = () => Date.now(), maxAgeMs = 120000} = {}) {
  function write(entry) {
    const value = normaliseEntry(entry);
    if (!value) throw Error('invalid_journal_entry');
    mkdirSync(dirname(path), {recursive: true});
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(value), {encoding: 'utf8', mode: 0o600});
    renameSync(tmp, path);
    return value;
  }
  return {
    path,
    /** Record an intended mutation. Must succeed before the worker may proceed. */
    record({op, target, before, expect, action}) {
      if (!ACTIONS.has(action)) throw Error('invalid_journal_action');
      const current = this.read();
      const t = now();
      if (current && current.op !== op) throw Error('journal_busy');
      const actions = current ? [...current.actions, action] : [action];
      return write({version: JOURNAL_VERSION, op, target, before: current ? current.before : before,
        expect, actions, createdAt: current ? current.createdAt : t, updatedAt: t});
    },
    /** Update the state the worker reported after a confirmed mutation. */
    confirm({op, expect}) {
      const current = this.read();
      if (!current || current.op !== op) return null;
      return write({...current, expect, updatedAt: now()});
    },
    read() {
      let raw;
      try { raw = readFileSync(path, 'utf8'); } catch { return null; }
      if (raw.length > 4096) return {invalid: true};
      try { return normaliseEntry(JSON.parse(raw)) ?? {invalid: true}; } catch { return {invalid: true}; }
    },
    isStale(entry) {
      return !entry || entry.invalid === true || now() - entry.updatedAt > maxAgeMs || entry.updatedAt > now() + 5000;
    },
    clear() {
      try { rmSync(path, {force: true}); return true; } catch { return false; }
    }
  };
}
