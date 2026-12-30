/**
 * FF-119: per-category profile of the app's suggestion mode. Each category keeps its own automation
 * level, trigger threshold, detail and language; changing one category never changes another, and
 * nothing here is global. The desktop UI stores the profile in suggestion-profile.json and sends it
 * to the worker with auto-start (base64 JSON).
 *   level      off | offer (FF-116: a discreet offer, nothing sent before a click) | auto (sent at once)
 *   threshold  strict (only questions/requests the classifier is sure about) | balanced (FF-113/114
 *              classifier) | sensitive (plain keyword rules; own speech still never triggers)
 *   detail     brief | standard | detailed     language  auto | pl | en | fr
 */
export const PROFILE_CATEGORIES = Object.freeze(['question', 'risk', 'action', 'conflict', 'reply', 'language', 'negotiation', 'english']);
export const LEVELS = Object.freeze(['off', 'offer', 'auto']);
export const THRESHOLDS = Object.freeze(['strict', 'balanced', 'sensitive']);
export const DETAILS = Object.freeze(['brief', 'standard', 'detailed']);
export const PROFILE_LANGUAGES = Object.freeze(['auto', 'pl', 'en', 'fr']);
export const PROFILE_SECONDS = Object.freeze([2, 30, 60, 180]);
const OFF_BY_DEFAULT = new Set(['english']);
const MAX_ARG_CHARS = 4096;

const entryDefaults = category => ({ level: OFF_BY_DEFAULT.has(category) ? 'off' : 'offer', threshold: 'balanced', detail: 'standard', language: 'auto' });
const pick = (value, allowed, fallback) => (typeof value === 'string' && allowed.includes(value) ? value : fallback);

export function normalizeSuggestionProfile(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const cats = src.categories && typeof src.categories === 'object' && !Array.isArray(src.categories) ? src.categories : {};
  const categories = {};
  for (const category of PROFILE_CATEGORIES) {
    const d = entryDefaults(category);
    const e = Object.hasOwn(cats, category) && cats[category] && typeof cats[category] === 'object' ? cats[category] : {};
    categories[category] = Object.freeze({
      level: pick(e.level, LEVELS, d.level),
      threshold: pick(e.threshold, THRESHOLDS, d.threshold),
      detail: pick(e.detail, DETAILS, d.detail),
      language: pick(e.language, PROFILE_LANGUAGES, d.language)
    });
  }
  return Object.freeze({
    version: 1,
    seconds: PROFILE_SECONDS.includes(src.seconds) ? src.seconds : 60,
    categories: Object.freeze(categories)
  });
}

export const defaultSuggestionProfile = () => normalizeSuggestionProfile({});

export function encodeProfileArg(profile) {
  return Buffer.from(JSON.stringify(normalizeSuggestionProfile(profile)), 'utf8').toString('base64');
}

// Worker side: null when the argument is not a valid profile (the caller then refuses to start).
export function parseProfileArg(arg) {
  if (typeof arg !== 'string' || arg.length < 4 || arg.length > MAX_ARG_CHARS || !/^[A-Za-z0-9+/]+={0,2}$/.test(arg)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(arg, 'base64').toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) return null;
    return normalizeSuggestionProfile(parsed);
  } catch {
    return null;
  }
}

export const enabledCategories = profile => PROFILE_CATEGORIES.filter(c => profile.categories[c].level !== 'off');
