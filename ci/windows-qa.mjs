/**
 * Local, offline Windows acceptance checks. No credentials, transcripts, network
 * or microphone are accessed. Exit 0 only when all available checks succeed.
 * Results are user-visible in a per-user diagnostics directory.
 */
import {spawnSync} from 'node:child_process';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {homedir} from 'node:os';
import {isolatedQaEnvironment,qaPlan,redactDiagnostic,summarizeStep,validateReportFolder} from './windows-qa-lib.mjs';

const root=resolve(import.meta.dirname,'..');
const nonWindows=process.platform!=='win32';
const smokeOnly=process.argv.includes('--smoke');
const reportOverride=process.argv.find(a=>a.startsWith('--output-dir='))?.slice('--output-dir='.length);
const outputDir=validateReportFolder(reportOverride || join(process.env.LOCALAPPDATA || join(homedir(),'AppData','Local'),'FfAssistant-Preview','Diagnostyka'));
const checks=qaPlan(root);
const isolatedEnv=isolatedQaEnvironment(process.env);
const appVersion=JSON.parse(readFileSync(join(root,'package.json'),'utf8')).version;
const result={schemaVersion:1,version:appVersion,mode:'offline-only',windows:!nonWindows,
  runAt:new Date().toISOString(),summary:{passed:0,failed:0,skipped:0},checks:[],
  privacy:'Dane syntetyczne. Bez sieci i analizy rozmów. Zmienne API wyłączone w procesach testowych.'};

console.log(`Ff Assistant v${appVersion} — DIAGNOSTYKA OFFLINE`);
console.log('Brak połączeń z Fireflies i OpenAI. Nie zapisuję transkrypcji ani kluczy.');
for (const spec of checks){
  if (smokeOnly && spec.id==='unit'){
    result.checks.push({id:spec.id,label:spec.label,status:'skipped',reason:'smoke-mode: prevent nested test runner'});
    result.summary.skipped++;
    console.log('POMINIĘTO: pełny zestaw Node (tylko szybki test diagnostyki)');
    continue;
  }
  if (nonWindows && spec.command==='powershell.exe'){
    result.checks.push({id:spec.id,label:spec.label,status:'skipped',reason:'requires Windows PowerShell 5.1'});
    result.summary.skipped++;
    console.log(`POMINIĘTO: ${spec.label} (wymaga Windows)`);
    continue;
  }
  console.log(`SPRAWDZAM: ${spec.label}`);
  const start=Date.now();
  const p=spawnSync(spec.command,spec.args,{cwd:root,env:isolatedEnv,encoding:'utf8',timeout:spec.ms,
    maxBuffer:2*1024*1024,windowsHide:true,shell:false});
  const status=(p.status===0&&!p.error)?'ok':'failed';
  const diag=summarizeStep({status,code:p.status,signal:p.signal,durationMs:Date.now()-start,
    stdout:p.stdout,stderr: p.error? `${p.error.code||'process_error'} ${p.error.message}`:p.stderr},process.env);
  result.checks.push({id:spec.id,label:spec.label,...diag});
  result.summary[status==='ok'?'passed':'failed']++;
  console.log(status==='ok'?`OK: ${spec.label}`:`BŁĄD: ${spec.label} (${p.error?.code||p.status||'unknown'})`);
}

const suffix=new Date().toISOString().replaceAll(/[-:TZ.]/g,'').slice(0,14);
mkdirSync(outputDir,{recursive:true});
const dest=join(outputDir,`FfAssistant-QA-${suffix}.json`);
writeFileSync(dest, JSON.stringify(result,null,2)+'\n','utf8');
const checklist=join(outputDir,'ODBIOR-WINDOWS.txt');
writeFileSync(checklist,[
  'Ff Assistant — odbiór manualny; tylko DEMO bez API',
  '[ ] Przyciski Uruchom demo / Podpowiedź / Anuluj / Zatrzymaj są czytelne.',
  '[ ] Polskie znaki w oknie podpowiedzi wyglądają prawidłowo.',
  '[ ] Ctrl+Alt+7 działa, gdy aktywny jest Notatnik.',
  '[ ] Kopiuj wymaga kliknięcia, nic nie kopiuje się automatycznie.',
  '[ ] Zatrzymaj czyści podpowiedź i zwalnia Ctrl+Alt+7.',
  '[ ] Po ponownym otwarciu aplikacji DEMO da się uruchomić.',
  'Nie uruchamiaj RUN-WINDOWS-LIVE-OPTIN.cmd bez odpowiednich zgód i uprawnień.',
  '',
].join('\r\n'),'utf8');
console.log('');
console.log(`Podsumowanie: ${result.summary.passed} OK, ${result.summary.failed} błędów, ${result.summary.skipped} pominiętych.`);
console.log('Raport diagnostyczny zapisany w: '+redactDiagnostic(dest,process.env));
if(nonWindows) console.log('Na Linux pominięto kontrolę Windows PowerShell — brak pełnego odbioru Windows.');
if(result.summary.failed) process.exitCode=1;
