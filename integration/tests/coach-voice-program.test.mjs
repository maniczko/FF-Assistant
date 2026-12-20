import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PROGRAM_STAGES,
  STATION_CHECKLIST,
  EIGHT_STEP_LESSON,
  createProgramState,
  computeProgramPosition,
  adjustProgram,
  buildDailySession,
  recordProgramSession,
  recordStationChecklist,
  buildProgramCheckpoints
} from '../coach/voice-program.mjs';
import { CoachProfileVault } from '../coach/profile-vault.mjs';
import { createCoachApiHandler } from '../coach/explorer-coach-routes.mjs';

const DAY = 86_400_000;
const T0 = new Date('2026-01-05T08:00:00Z');
const at = (days) => new Date(T0.getTime() + days * DAY);

function baseline({ days, range = 6, wpm = 180, shift = 20, priorities = ['pace_fast', 'pitch_range', 'uptalk'], recordId }) {
  return {
    kind: 'VoiceBaselineProfile',
    recordId,
    createdAtUtc: at(days).toISOString(),
    map: { pitchRangeSemitones: range, pitchMinHz: 100, pitchMaxHz: 140, pitchMeanHz: 118, pitchStdDevHz: 8, wpm, pressureWpmShiftPct: shift },
    priorities: priorities.map((id, i) => ({ id, severity: 5 - i, text: `Priorytet ${id}` }))
  };
}

test('FF-256: 5 stages cover weeks 1–12 contiguously; week, stage and manual progression are computed', () => {
  assert.equal(PROGRAM_STAGES.length, 5);
  const covered = PROGRAM_STAGES.flatMap(s => Array.from({ length: s.weeks[1] - s.weeks[0] + 1 }, (_, i) => s.weeks[0] + i));
  assert.deepEqual(covered, Array.from({ length: 12 }, (_, i) => i + 1));
  assert.deepEqual(PROGRAM_STAGES.map(s => s.title), ['Fundament', 'Brzmienie', 'Wyrazistość', 'Ekspresja', 'Poziom dziennikarski']);
  for (const s of PROGRAM_STAGES) for (const e of s.exercises) assert.ok(e.levels.length >= 2 && e.targets.length, e.id);
  assert.equal(EIGHT_STEP_LESSON.length, 8);

  const st = createProgramState({ now: T0 });
  assert.deepEqual([computeProgramPosition(st, at(0)).week, computeProgramPosition(st, at(0)).stage], [1, 1]);
  assert.deepEqual([computeProgramPosition(st, at(21)).week, computeProgramPosition(st, at(21)).stageTitle], [4, 'Brzmienie']);
  assert.equal(computeProgramPosition(st, at(56)).stage, 4);
  assert.equal(computeProgramPosition(st, at(80)).week, 12);
  assert.equal(computeProgramPosition(st, at(84)).finished, true);
  assert.equal(computeProgramPosition(st, at(-3)).week, 1, 'clock skew never yields week 0');

  const repeated = adjustProgram(st, -1, at(21));
  assert.equal(computeProgramPosition(repeated, at(21)).week, 3, 'repeat week');
  const ahead = adjustProgram(st, +1, at(21));
  assert.equal(computeProgramPosition(ahead, at(21)).week, 5);
  assert.equal(computeProgramPosition(adjustProgram(st, -1, at(0)), at(0)).week, 1, 'clamped at week 1');
  assert.equal(computeProgramPosition(adjustProgram(st, 1, at(83)), at(83)).week, 12, 'clamped at week 12');
});

test('FF-256 AC: daily session has exactly 3 elements, 10–15 min, follows the voice map and does not stagnate', () => {
  let st = createProgramState({ now: T0 });
  const mapA = baseline({ days: 0, priorities: ['ending_fade', 'pace_fast'] });
  const mapB = baseline({ days: 0, priorities: ['hesitations', 'natural_range'] });
  const a = buildDailySession({ state: st, baseline: mapA, now: at(1) });
  const b = buildDailySession({ state: st, baseline: mapB, now: at(1) });
  for (const s of [a, b]) {
    assert.deepEqual(s.elements.map(e => e.kind), ['diagnosis', 'drill', 'comparison_take']);
    assert.ok(s.totalMinutes >= 10 && s.totalMinutes <= 15, String(s.totalMinutes));
    assert.equal(s.stage, 1);
  }
  assert.equal(a.elements[1].exerciseId, 'breath_costal', 'fade → breath support');
  assert.equal(a.elements[0].priorityId, 'ending_fade');
  assert.equal(b.elements[1].exerciseId, 'soft_onset', 'natural range → soft onset');
  assert.equal(b.personalised, true);
  const hesitationOnly = buildDailySession({ state: st, baseline: baseline({ days: 0, priorities: ['hesitations'] }), now: at(1) });
  assert.notEqual(hesitationOnly.elements[1].exerciseId, 'soft_onset', 'soft onset must not claim to target hesitations');
  assert.equal(hesitationOnly.personalised, false);
  const none = buildDailySession({ state: st, baseline: null, now: at(1) });
  assert.match(none.elements[0].text, /Mapy głosu/);
  assert.equal(none.personalised, false);

  // Rotate exercises, but do not treat recorded practice as a verified pass.
  const served = [];
  for (let d = 1; d <= 6; d += 1) {
    const s = buildDailySession({ state: st, baseline: mapA, now: at(d) });
    served.push(`${s.elements[1].exerciseId}@${s.elements[1].level}`);
    st = recordProgramSession(st, { exerciseId: s.elements[1].exerciseId, now: at(d) });
  }
  const ids = served.map(x => x.split('@')[0]);
  for (let i = 1; i < ids.length; i += 1) assert.notEqual(ids[i], ids[i - 1], `no back-to-back drill: ${served.join(' ')}`);
  assert.ok(new Set(ids).size >= 2, served.join(' '));
  assert.ok(ids.filter(x => x === 'breath_costal').length >= 3, `priority drill dominates: ${served.join(' ')}`);
  assert.ok(served.every(x => x.endsWith('@1')), `unverified sessions must not raise levels: ${served.join(' ')}`);
  assert.ok(st.sessions.every(s => s.evaluation?.status === 'not_evaluated'));
  assert.throws(() => recordProgramSession(st, { exerciseId: 'nope' }), /unknown_program_exercise/);

  // Stage 4 picks expression drills for an uptalk priority.
  const s4 = buildDailySession({ state: createProgramState({ now: T0 }), baseline: baseline({ days: 0, priorities: ['uptalk'] }), now: at(60) });
  assert.equal(s4.elements[1].exerciseId, 'cadence');
});

test('FF-256 AC: checkpoints T4/T8/T12 compare with week 0; manual test any time; trend vs week 0', () => {
  const st = createProgramState({ now: T0, week0BaselineId: 'vb-0' });
  const w0 = baseline({ days: -1, recordId: 'vb-0' });
  let cp = buildProgramCheckpoints({ state: st, baselines: [w0], now: at(10) });
  assert.equal(cp.hasWeek0, true);
  assert.equal(cp.dueCheckpoint, null, 'nothing due in week 2');
  assert.equal(cp.trendVsWeek0, null);

  cp = buildProgramCheckpoints({ state: st, baselines: [w0], now: at(22) });
  assert.equal(cp.dueCheckpoint.label, 'T4');

  const t4 = baseline({ days: 23, range: 8.5, wpm: 160, shift: 8, priorities: ['pitch_range', 'uptalk'], recordId: 'vb-4' });
  cp = buildProgramCheckpoints({ state: st, baselines: [w0, t4], now: at(24) });
  assert.equal(cp.dueCheckpoint, null);
  const c4 = cp.checkpoints.find(c => c.week === 4);
  assert.equal(c4.done, true);
  assert.equal(c4.comparison.deltas.pitchRangeSemitones, 2.5);
  assert.equal(c4.comparison.deltas.wpm, -20);
  assert.deepEqual(c4.comparison.resolvedPriorities, ['pace_fast']);
  assert.equal(cp.trendVsWeek0.deltas.pressureWpmShiftPct, -12);

  cp = buildProgramCheckpoints({ state: st, baselines: [w0, t4], now: at(50) });
  assert.equal(cp.dueCheckpoint.label, 'T8');
  cp = buildProgramCheckpoints({ state: st, baselines: [w0, t4], now: at(80) });
  assert.equal(cp.dueCheckpoint.label, 'T12', 'latest overdue checkpoint is offered');
  assert.equal(cp.checkpoints.find(c => c.week === 8).due, true);

  const noMap = buildProgramCheckpoints({ state: createProgramState({ now: T0 }), baselines: [], now: at(30) });
  assert.equal(noMap.hasWeek0, false);
  assert.equal(noMap.dueCheckpoint, null, 'no checkpoint without a week-0 voice map');

  // A manual test before T4 counts toward the trend but does not complete T4.
  const manual = baseline({ days: 5, range: 7, recordId: 'vb-m' });
  cp = buildProgramCheckpoints({ state: st, baselines: [w0, manual], now: at(22) });
  assert.equal(cp.checkpoints[0].done, false);
  assert.equal(cp.trendVsWeek0.deltas.pitchRangeSemitones, 1);
});

test('FF-256 AC: station checklist covers mic distance, p/b off-axis, proximity effect, camera and posture', () => {
  const ids = STATION_CHECKLIST.map(c => c.id);
  for (const id of ['mic_distance', 'mic_off_axis', 'proximity_effect', 'camera_eye_level', 'eye_contact', 'posture']) assert.ok(ids.includes(id), id);
  assert.match(STATION_CHECKLIST.find(c => c.id === 'mic_distance').text, /15 cm/);
  assert.match(STATION_CHECKLIST.find(c => c.id === 'mic_off_axis').text, /p\/b/);
  const partial = recordStationChecklist({}, { checkedIds: ['mic_distance', 'posture', 'bogus', 'posture'], now: T0 });
  assert.deepEqual(partial.checklist.checked, ['mic_distance', 'posture']);
  assert.equal(partial.checklist.complete, false);
  assert.equal(partial.checklist.missing.length, STATION_CHECKLIST.length - 2);
  assert.equal(recordStationChecklist({}, { checkedIds: ids }).checklist.complete, true);
});

test('FF-256 routes: start, view data in Training Center / Progress / Voice Coach, session, adjust, checklist, per-profile isolation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-voice-program-'));
  const vault = new CoachProfileVault({ rootDir: path.join(dir, 'vault'), masterSecret: 'secret-ff256-program-0123456789' });
  const handler = createCoachApiHandler({ vault, recordingsDir: path.join(dir, 'rec') });
  const save = (b) => vault.saveEncryptedRecord({ profileId: 'prywatne', kind: 'voice_baseline', recordId: b.recordId, payload: b });
  const now = Date.now();
  save({ ...baseline({ days: 0, priorities: ['ending_fade', 'pace_fast'], recordId: 'vb-000000000000001' }), createdAtUtc: new Date(now - DAY).toISOString() });

  const before = await handler({ action: 'get_view_data', view: 'training_center', profileId: 'prywatne' });
  assert.equal(before.voiceProgram.started, false);
  assert.equal(before.voiceProgram.hasVoiceMap, true);
  assert.equal(before.voiceProgram.checklistItems.length, STATION_CHECKLIST.length);

  const started = await handler({ action: 'start_voice_program', profileId: 'prywatne' });
  assert.equal(started.ok, true);
  assert.equal(started.voiceProgram.position.week, 1);
  assert.deepEqual(started.voiceProgram.today.elements.map(e => e.kind), ['diagnosis', 'drill', 'comparison_take']);
  assert.equal(started.voiceProgram.today.personalised, true);
  assert.equal(started.voiceProgram.checkpoints.hasWeek0, true);
  assert.equal((await handler({ action: 'start_voice_program', profileId: 'prywatne' })).reason, 'voice_program_already_started');

  const drill = started.voiceProgram.today.elements[1].exerciseId;
  const done = await handler({ action: 'complete_program_session', profileId: 'prywatne', exerciseId: drill });
  assert.equal(done.voiceProgram.sessionsDone, 1);
  assert.equal((await handler({ action: 'complete_program_session', profileId: 'prywatne', exerciseId: 'x' })).reason, 'unknown_program_exercise');

  let adj;
  for (let i = 0; i < 3; i += 1) adj = await handler({ action: 'adjust_voice_program', profileId: 'prywatne', delta: 1 });
  assert.equal(adj.voiceProgram.position.week, 4);
  assert.equal(adj.voiceProgram.position.stageTitle, 'Brzmienie');
  assert.equal(adj.voiceProgram.checkpoints.dueCheckpoint.label, 'T4');

  // Checkpoint = the FF-251 diagnosis saved again; it is matched to T4 and compared with week 0.
  save({ ...baseline({ days: 0, range: 9, wpm: 150, recordId: 'vb-000000000000002' }), createdAtUtc: new Date(now + 1000).toISOString() });
  const prog = await handler({ action: 'get_view_data', view: 'progress', profileId: 'prywatne' });
  const t4 = prog.voiceProgram.checkpoints.checkpoints[0];
  assert.equal(t4.done, true);
  assert.equal(t4.comparison.deltas.pitchRangeSemitones, 3);
  assert.equal(prog.voiceProgram.checkpoints.dueCheckpoint, null);

  const chk = await handler({ action: 'save_station_checklist', profileId: 'prywatne', checkedIds: ['mic_distance', 'mic_off_axis'] });
  assert.deepEqual(chk.checklist.checked, ['mic_distance', 'mic_off_axis']);
  const vc = await handler({ action: 'get_view_data', view: 'voice_coach', profileId: 'prywatne' });
  assert.equal(vc.voiceProgram.checklist.checked.length, 2);
  assert.equal(vc.voiceProgram.position.week, 4, 'checklist save keeps the programme');

  const other = await handler({ action: 'get_view_data', view: 'training_center', profileId: 'onedynamics' });
  assert.equal(other.voiceProgram.started, false);
  assert.equal(other.voiceProgram.checklist, null);
  const raw = fs.readFileSync(path.join(dir, 'vault', 'profiles', 'prywatne', 'voice_program', 'state.enc.json'), 'utf8');
  assert.ok(!raw.includes('mic_distance'), 'programme state is encrypted');
  const dash = await handler({ action: 'get_view_data', view: 'dashboard', profileId: 'prywatne' });
  assert.equal(dash.voiceProgram, null, 'not loaded outside its views');
});
