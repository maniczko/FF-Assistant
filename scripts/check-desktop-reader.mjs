import {createWindowsTextReader} from '../integration/capture/windows-text-reader.mjs';

const reader = createWindowsTextReader();
try {
  const result = await reader.capture();
  const report = result.ok ? {
    ok:true, utterances:result.utteranceCount, latestTimestampSeconds:result.lastSeconds,
    chars:result.text.length, containsQuestion:result.text.includes('?')
  } : {ok:false,code:result.code};
  process.stdout.write(JSON.stringify(report)+'\n');
  if (!result.ok) process.exitCode = 1;
} finally {
  reader.stop();
}
