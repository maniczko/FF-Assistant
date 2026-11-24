/** Offline QA helpers. This file never opens sockets or reads application data. */
import {resolve, relative, isAbsolute} from 'node:path';

export const SECRET_VARIABLES = Object.freeze([
  'OPENAI_API_KEY', 'FIREFLIES_API_KEY', 'FIREFLIES_TRANSCRIPT_ID',
  'OPENAI_ORG_ID', 'OPENAI_PROJECT', 'OPENAI_BASE_URL',
]);

export function isolatedQaEnvironment(env = process.env) {
  const clean = {...env};
  for (const key of SECRET_VARIABLES) delete clean[key];
  // Allow Windows PowerShell 5.1 to reconstruct its own module paths when
  // launched from a PowerShell 7 host with an incompatible PSModulePath.
  if (process.platform === 'win32') delete clean.PSModulePath;
  return clean;
}

export function qaPlan(root, nodePath = process.execPath) {
  return [
    {id:'encoding', label:'Kodowanie skryptów PowerShell', command:nodePath, args:['ci/verify-ps-encodings.mjs'], ms:30000},
    {id:'source', label:'Niezmienność odzyskanego v4', command:nodePath, args:['ci/verify-sources.mjs'], ms:30000},
    {id:'live', label:'Integralność Live Copilot', command:nodePath, args:['ci/verify-artifacts.mjs'], ms:30000},
    {id:'unit', label:'Testy automatyczne Node.js', command:nodePath, args:['--test'], ms:120000},
    {id:'preflight', label:'Kontrola Windows PowerShell 5.1', command:'powershell.exe', args:['-NoLogo','-NoProfile','-NonInteractive','-File','scripts/Preflight-Windows.ps1'], ms:45000},
    {id:'bridge', label:'Most Node-PowerShell', command:'powershell.exe', args:['-NoLogo','-NoProfile','-NonInteractive','-File','ci/test-windows-integration.ps1'], ms:45000},
    {id:'livebridge', label:'Ręczna sesja Live (syntetyczna)', command:'powershell.exe', args:['-NoLogo','-NoProfile','-NonInteractive','-File','ci/test-windows-live-manual.ps1'], ms:45000},
    {id:'helper', label:'Komponenty okna WinForms (bez GUI)', command:'powershell.exe', args:['-NoLogo','-NoProfile','-NonInteractive','-File','ci/test-windows-live-ui.ps1'], ms:45000},
  ];
}

export function redactDiagnostic(value, env = process.env) {
  let result=String(value ?? '');
  // Delete credentials if a test accidentally prints their current values.
  for(const k of SECRET_VARIABLES){
    const secret=String(env[k]??'');
    if(secret.length>=4) result=result.split(secret).join('[UKRYTO]');
  }
  for (const loc of [env.USERPROFILE, env.HOMEPATH, env.HOME, env.LOCALAPPDATA, env.APPDATA, env.TEMP]) {
    const full=String(loc??'');
    if(full.length>=6) {
      result=result.split(full).join('[FOLDER_UZYTKOWNIKA]');
      result=result.split(full.replaceAll('\\','/')).join('[FOLDER_UZYTKOWNIKA]');
    }
  }
  // Some Windows tools spell user paths without the exact same casing.
  result=result.replace(/(?:[A-Za-z]:\\Users\\)[^\\\r\n]+/gi,'[FOLDER_UZYTKOWNIKA]');
  result=result.replace(/(?:[A-Za-z]:\/Users\/)[^\/\r\n]+/gi,'[FOLDER_UZYTKOWNIKA]');
  result=result.replace(/sk-[a-z0-9_\-]{12,}/gi,'[UKRYTO]');
  return result;
}

export function summarizeStep({status, code, signal, durationMs, stdout, stderr}, env=process.env){
  // The report deliberately contains only short sanitized failure context.
  const combined=status==='ok' ? '' : redactDiagnostic([stdout,stderr].filter(Boolean).join('\n'),env);
  const section=combined.split(/(?:✖ failing tests:|# failing tests:)/i).pop();
  const name=section.match(/(?:✖|not ok \d+ -)\s+([^\r\n]+?)(?:\s+\([\d.]+ms\))?\s*$/m)?.[1];
  const cause=section.match(/(?:AssertionError[^\r\n]*|Error \[[^\]]+\]:[^\r\n]*|Error:[^\r\n]*|expected:[^\r\n]*|actual:[^\r\n]*)/g)?.slice(0,4).join('; ');
  const error= combined
    .split('\n').filter(Boolean).slice(-12).join('\n').slice(-2400);
  return {status, exitCode:Number.isInteger(code)?code:null, signal:signal??null,
    durationMs, ...(name?{failedTest:name.slice(0,300)}:{}), ...(cause?{failureCause:cause.slice(0,1000)}:{}), ...(error?{failureExcerpt:error}: {})};
}

export function validateReportFolder(path) {
  const r=resolve(path);
  // Diagnostic path can be chosen by the user; don't attempt to infer any other files from it.
  if(!isAbsolute(r)||r.includes('\0')) throw new Error('Invalid report folder');
  return r;
}
