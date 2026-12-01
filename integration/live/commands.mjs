/** FF-104/105: validated live & desktop commands; never treat transcript text as executable prompt. */
import { readFileSync } from 'node:fs';

const ID_RE = /^[a-zA-Z0-9_-]{1,40}$/;
const SHORT_IDS = new Set(['answer-short', 'ask-risk', 'next-step']);
const OUTPUT_MODES = new Set(['widget', 'full', 'both']);
const STYLES = new Set(['plain', 'structured', 'table']);
const LENGTHS = new Set(['brief', 'standard', 'detailed']);
const NOTION_MODES = new Set(['auto', 'decisions', 'tasks', 'risks', 'reply']);
const MAX_COMMANDS = 200;

function freezeCommand(id, {
  title, instruction, profile, maxOutputTokens, maxAnswerChars, maxContextChars,
  outputMode = 'both', language = 'auto', style = 'plain', length = 'standard',
  triggerMode = 'manual', autoCopy = false, autoHideSeconds = 14, dualOutput = null,
  useNotion = false, notionMode = 'auto', notionLimit = 5
}) {
  const isExtended = profile === 'extended';
  const normalizedOutputMode = OUTPUT_MODES.has(outputMode) ? outputMode : 'both';
  const normalizedStyle = STYLES.has(style) ? style : 'plain';
  const normalizedLength = LENGTHS.has(length) ? length : 'standard';
  const normalizedLanguage = typeof language === 'string' && (/^auto$/i.test(language) || /^[a-z]{2,8}$/i.test(language))
    ? language.toLowerCase()
    : 'auto';
  const normalizedTrigger = triggerMode === 'oneClick' ? 'oneClick' : 'manual';
  const normalizedHide = Number.isInteger(autoHideSeconds) && autoHideSeconds >= 0 && autoHideSeconds <= 120
    ? autoHideSeconds : 14;
  const normalizedNotionMode = NOTION_MODES.has(notionMode) ? notionMode : 'auto';
  const normalizedNotionLimit = Number.isInteger(notionLimit) && notionLimit >= 1 && notionLimit <= 8 ? notionLimit : 5;
  return Object.freeze({
    id,
    title,
    instruction,
    profile: isExtended ? 'extended' : 'short',
    outputMode: normalizedOutputMode,
    language: normalizedLanguage,
    style: normalizedStyle,
    length: normalizedLength,
    triggerMode: normalizedTrigger,
    autoCopy: autoCopy === true,
    autoHideSeconds: normalizedHide,
    useNotion: useNotion === true,
    notionMode: normalizedNotionMode,
    notionLimit: normalizedNotionLimit,
    ...(typeof dualOutput === 'boolean' ? { dualOutput } : {}),
    maxOutputTokens: maxOutputTokens ?? (isExtended ? 900 : 240),
    maxAnswerChars: maxAnswerChars ?? (isExtended ? 4000 : 500),
    maxContextChars: maxContextChars ?? (isExtended ? 10000 : 3000)
  });
}

export const COMMANDS = Object.freeze({
  'suggest-questions': freezeCommand('suggest-questions', {
    title: 'Pytania do spotkania',
    instruction: 'Na podstawie wyłącznie bieżącego fragmentu zaproponuj maksymalnie trzy krótkie, konkretne pytania, które pomogą doprecyzować ryzyka, odpowiedzialność, terminy lub dalsze kroki. Nie wymyślaj faktów. Jeśli nie ma podstaw do pytań, napisz, że brak wystarczającego kontekstu.',
    profile: 'extended', outputMode: 'both', style: 'structured'
  }),
  'answer-short': freezeCommand('answer-short', {
    title: 'Odpowiedz krótko',
    instruction: 'Zaproponuj jedno lub dwa krótkie, naturalne zdania do powiedzenia w odpowiedzi na ostatnie pytanie. Jeśli rozmowa nie zawiera pytania, zaproponuj jedno użyteczne dopytanie.',
    profile: 'short',
    outputMode: 'widget'
  }),
  'ask-risk': freezeCommand('ask-risk', {
    title: 'Dopytaj o ryzyko',
    instruction: 'Zaproponuj jedno konkretne pytanie o ryzyko, zależności, termin lub odpowiedzialność, wynikające wyłącznie z kontekstu.',
    profile: 'short',
    outputMode: 'widget'
  }),
  'next-step': freezeCommand('next-step', {
    title: 'Ustal konkret',
    instruction: 'Zaproponuj krótkie zdanie prowadzące do ustalenia następnego działania. Nie wymyślaj dat, kosztów ani właścicieli.',
    profile: 'short',
    outputMode: 'widget'
  }),
  'summarize': freezeCommand('summarize', {
    title: 'Podsumuj',
    instruction: 'Podsumuj zwięźle ten fragment rozmowy w 3–5 krótkich punktach (kluczowe ustalenia, otwarte tematy i kolejne kroki). Nie wymyślaj faktów, dat ani decyzji spoza tekstu.',
    profile: 'extended',
    outputMode: 'both',
    style: 'structured',
    maxOutputTokens: 900,
    maxAnswerChars: 3500,
    maxContextChars: 10000
  }),
  'translate-fr': freezeCommand('translate-fr', {
    title: 'Przetłumacz na francuski',
    instruction: 'Przetłumacz podany fragment rozmowy na naturalny, profesjonalny język francuski. Zachowaj znaczenie, nazwy własne, daty i liczby. Zwróć wyłącznie gotowe tłumaczenie po francusku.',
    profile: 'extended',
    outputMode: 'both',
    language: 'fr',
    style: 'plain',
    dualOutput: false,
    maxOutputTokens: 900,
    maxAnswerChars: 3500,
    maxContextChars: 10000
  }),
  'assess-risk': freezeCommand('assess-risk', {
    title: 'Oszacuj ryzyko',
    instruction: 'Wskaż w krótkiej liście wypunktowanej główne ryzyka, niejasności, zależności i brakujące ustalenia wynikające wyłącznie z tego fragmentu rozmowy oraz 1 konkretne pytanie zabezpieczające. Nie wymyślaj faktów.',
    profile: 'extended',
    outputMode: 'both',
    style: 'structured',
    maxOutputTokens: 750,
    maxAnswerChars: 3000,
    maxContextChars: 8000
  })
});

export function createCommandRegistry(entries = []) {
  const map = { ...COMMANDS };
  if (!Array.isArray(entries)) return Object.freeze(map);
  let count = 0;
  for (const raw of entries) {
    if (count >= MAX_COMMANDS) break;
    if (!raw || typeof raw !== 'object') continue;
    const enabled = raw.Enabled ?? raw.enabled ?? true;
    const id = String(raw.Id ?? raw.id ?? '').trim();
    const title = String(raw.Name ?? raw.name ?? raw.title ?? '').trim();
    const instruction = String(raw.Prompt ?? raw.prompt ?? raw.instruction ?? '').trim();
    if (!ID_RE.test(id) || !title || title.length > 80 || !instruction || instruction.length > 12000) continue;
    count++;
    if (enabled === false) continue;
    const rawProfile = String(raw.Profile ?? raw.profile ?? '').trim().toLowerCase();
    const profile = rawProfile === 'short' || rawProfile === 'extended'
      ? rawProfile
      : (SHORT_IDS.has(id) ? 'short' : 'extended');
    const rawOutput = String(raw.OutputMode ?? raw.outputMode ?? '').trim().toLowerCase();
    const rawLang = String(raw.Language ?? raw.language ?? 'auto').trim().toLowerCase();
    const rawStyle = String(raw.Style ?? raw.style ?? 'plain').trim().toLowerCase();
    const rawLength = String(raw.Length ?? raw.length ?? 'standard').trim().toLowerCase();
    const rawTrig = String(raw.TriggerMode ?? raw.triggerMode ?? 'manual').trim();
    const rawAutoCopy = raw.AutoCopy ?? raw.autoCopy ?? false;
    const rawHide = raw.AutoHideSeconds ?? raw.autoHideSeconds ?? 14;
    const rawDual = raw.DualOutput ?? raw.dualOutput;
    const rawUseNotion = raw.UseNotion ?? raw.useNotion ?? false;
    const rawNotionMode = String(raw.NotionMode ?? raw.notionMode ?? 'auto').trim().toLowerCase();
    const rawNotionLimit = raw.NotionLimit ?? raw.notionLimit ?? 5;
    map[id] = freezeCommand(id, {
      title, instruction, profile,
      outputMode: OUTPUT_MODES.has(rawOutput) ? rawOutput : 'both',
      language: rawLang,
      style: rawStyle,
      length: rawLength,
      triggerMode: rawTrig === 'oneClick' ? 'oneClick' : 'manual',
      autoCopy: rawAutoCopy === true,
      autoHideSeconds: Number.isInteger(rawHide) ? rawHide : 14,
      useNotion: rawUseNotion === true,
      notionMode: NOTION_MODES.has(rawNotionMode) ? rawNotionMode : 'auto',
      notionLimit: Number.isInteger(rawNotionLimit) ? rawNotionLimit : 5,
      ...(typeof rawDual === 'boolean' ? { dualOutput: rawDual } : {})
    });
  }
  return Object.freeze(map);
}

export function createAdHocCommand(instruction) {
  if (typeof instruction !== 'string' || !instruction.trim() || instruction.length > 2000 || /[\x00-\x1f\x7f]/.test(instruction)) {
    throw Error('invalid_ad_hoc_command');
  }
  return freezeCommand('adhoc', {
    title: 'Polecenie jednorazowe', instruction: instruction.trim(), profile: 'extended', outputMode: 'both'
  });
}

export function loadCommandsFromFile(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) return COMMANDS;
  try {
    const rawText = readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(rawText);
    const list = Array.isArray(parsed)
      ? parsed
      : (parsed && Array.isArray(parsed.commands) ? parsed.commands : (parsed ? [parsed] : []));
    return createCommandRegistry(list);
  } catch {
    return COMMANDS;
  }
}

export function getCommand(id, registry = COMMANDS) {
  const source = registry && typeof registry === 'object' ? registry : COMMANDS;
  if (typeof id !== 'string' || !Object.hasOwn(source, id)) throw Error('unknown_command');
  return source[id];
}
