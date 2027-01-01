#!/usr/bin/env node
/**
 * CLI for FF-262..FF-267:
 * Validates a local voice corpus folder (WAV PCM16, duration, SNR, clipping, lector consent,
 * R1 gain separation), writes anonymous appRuns JSON for validation-comparator.mjs, and
 * optionally generates FF-267 blind trainer decks via blind-assessment.mjs.
 *
 * Usage:
 *   node scripts/Validate-VoiceCorpus.mjs --dir <corpusDir> [--out <report.json>] [--blind-out <blindDir>]
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  validateCorpusDirectory,
  buildTrainerBlindPack
} from '../integration/coach/corpus-manifest-validator.mjs';

function parseArgs(argv) {
  const out = { dir: '', outFile: '', blindOutDir: '', allowShort: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dir' && argv[i + 1]) out.dir = argv[++i];
    else if (arg === '--out' && argv[i + 1]) out.outFile = argv[++i];
    else if (arg === '--blind-out' && argv[i + 1]) out.blindOutDir = argv[++i];
    else if (arg === '--allow-short') out.allowShort = true;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (!args.dir) {
  process.stderr.write('Usage: node scripts/Validate-VoiceCorpus.mjs --dir <corpusDir> [--out <report.json>] [--blind-out <blindDir>]\n');
  process.exit(2);
}

const report = validateCorpusDirectory({
  corpusDir: path.resolve(args.dir),
  allowShortTestOverride: args.allowShort
});

if (args.outFile) {
  const outPath = path.resolve(args.outFile);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
}

if (args.blindOutDir) {
  const manifestPath = path.join(path.resolve(args.dir), 'manifest.json');
  const manifestSamples = fs.existsSync(manifestPath)
    ? (JSON.parse(fs.readFileSync(manifestPath, 'utf8')).samples || [])
    : [];
  const metaById = new Map(manifestSamples.map(s => [s.sampleId, s]));
  const eligible = report.samples
    .filter(s => s.ok && !s.sampleId.endsWith('_gain_low') && !s.sampleId.endsWith('_gain_high'))
    .map(s => {
      const m = metaById.get(s.sampleId) || {};
      return {
        sampleId: s.sampleId,
        permission: m.permission || 'approved',
        language: m.language || 'pl',
        scenario: m.scenario || 'update'
      };
    });
  if (eligible.length > 0) {
    const pack = buildTrainerBlindPack(eligible);
    const blindDir = path.resolve(args.blindOutDir);
    fs.mkdirSync(blindDir, { recursive: true });
    fs.writeFileSync(path.join(blindDir, 'trainer-a.json'), JSON.stringify(pack.trainerA, null, 2) + '\n', 'utf8');
    fs.writeFileSync(path.join(blindDir, 'trainer-b.json'), JSON.stringify(pack.trainerB, null, 2) + '\n', 'utf8');
    fs.writeFileSync(
      path.join(blindDir, 'blind-key.json'),
      JSON.stringify({ schemaVersion: 1, task: pack.task, sampleOrder: pack.sampleOrder, key: pack.key }, null, 2) + '\n',
      'utf8'
    );
  }
}

for (const [gateName, g] of Object.entries(report.gates)) {
  const status = g.ready ? 'READY' : 'PENDING';
  process.stdout.write(`${gateName}: ${status} (${g.passed}/${g.required} OK${g.missing.length ? `, brak: ${g.missing.join(',')}` : ''}${g.failed.length ? `, błędy: ${g.failed.join(',')}` : ''}${g.extraIssues.length ? `, uwagi: ${g.extraIssues.join(',')}` : ''})\n`);
}
process.stdout.write(`GAIN_PAIR_DELTA_LUFS: ${report.gainPairCheck.deltaLufs === null ? 'n/a' : `${report.gainPairCheck.deltaLufs} dB`} (ok=${report.gainPairCheck.ok})\n`);
process.stdout.write(`ALL_READY: ${report.allReady}\n`);
process.exit(report.allReady ? 0 : 1);
