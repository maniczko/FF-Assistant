import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const stages = [
  'click_to_busy_card_ms', 'click_to_capture_ms', 'capture_ms',
  'shortcut_ready_ms', 'focus_check_ms',
  'worker_spawn_ms', 'observe_ms', 'expand_ms', 'tab_switch_ms', 'read_ms', 'settle_ms', 'restore_ms',
  'context_ms', 'retrieval_ms', 'worker_to_snapshot_ms', 'snapshot_ms',
  'budget_reserve_ms', 'headers_ms', 'ttft_ms', 'generation_ms', 'budget_settle_ms',
  'worker_ms', 'bridge_ms', 'present_ms', 'card_paint_ms', 'full_paint_ms', 'clipboard_ms',
  'max_chunk_gap_ms', 'max_text_gap_ms', 'max_loop_lag_ms', 'max_ui_delay_ms',
  'capture_age_ms', 'transcript_age_ms',
  'click_to_first_token_ms', 'click_to_widget_ms', 'click_to_terminal_ms',
  'obs_count', 'api_attempts', 'input_tokens', 'output_tokens', 'reasoning_tokens',
  'app_cpu_ms', 'app_working_set_mb', 'worker_working_set_mb'
];
const modes = ['offline_demo', 'openai_fixture', 'fireflies_live', 'fireflies_desktop'];
const outcomes = ['shown', 'error', 'timeout', 'cancelled', 'no_result'];

export function summarizeLatency(rows) {
  if (!Array.isArray(rows)) throw new TypeError('Expected an array of samples.');
  const result = [];
  for (const mode of modes) {
    for (const outcome of outcomes) {
      const group = rows.filter(row => row?.mode === mode && row?.outcome === outcome);
      if (!group.length) continue;
      const metrics = {};
      for (const stage of stages) {
        const sorted = group.map(row => row[stage]).filter(value =>
          typeof value === 'number' && Number.isFinite(value) && value >= 0).sort((a,b) => a-b);
        const n = sorted.length;
        const middle = Math.floor(n / 2);
        metrics[stage] = {
          n,
          p50: n ? (n % 2 ? sorted[middle] : (sorted[middle-1] + sorted[middle])/2) : null,
          p95: n ? sorted[Math.ceil(n * 0.95)-1] : null
        };
      }
      result.push({mode, outcome, n:group.length, metrics});
    }
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const report = summarizeLatency(JSON.parse(readFileSync(process.argv[2], 'utf8').replace(/^\uFEFF/, '')));
    if (!report.length) console.log('Brak danych.');
    for (const {mode, outcome, n, metrics} of report) {
      console.log(`${mode} / ${outcome} (${n} prób)`);
      for (const [name, stat] of Object.entries(metrics)) {
        console.log(`  ${name}: ${stat.n ? `n=${stat.n}, mediana=${stat.p50.toFixed(2)} ms, p95=${stat.p95.toFixed(2)} ms` : 'brak danych'}`);
      }
    }
  } catch {
    console.error('Użycie: node scripts/summarize-latency.mjs <plik-pomiarów.json>');
    process.exitCode = 1;
  }
}
