/** FF-123: persistent user audio output selection and L3 playback preferences (never auto-enables audio). */
import fs from 'node:fs';
import path from 'node:path';

export function resolveDefaultAudioConfigPath(env = process.env) {
  const local = env.LOCALAPPDATA || '';
  if (local) return path.join(local, 'FfAssistant-P0', 'audio-output.json');
  const home = env.USERPROFILE || env.HOME || '.';
  return path.join(home, '.ff-assistant', 'audio-output.json');
}

function sanitizeOptionalId(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 256 || /[\x00-\x1f\x7f]/.test(trimmed)) return null;
  return trimmed;
}

function sanitizeVolume(value, fallback = 0.8) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(1, Math.round(num * 100) / 100));
}

function sanitizeDuckFactor(value, fallback = 0.55) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0.25, Math.min(0.9, Math.round(num * 100) / 100));
}

export function normalizeAudioConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const selectedName = typeof src.selectedName === 'string' && !/[\x00-\x1f\x7f]/.test(src.selectedName)
    ? src.selectedName.slice(0, 512)
    : '';
  return Object.freeze({
    selectedId: sanitizeOptionalId(src.selectedId),
    selectedName,
    volume: sanitizeVolume(src.volume, 0.8),
    duckingOptIn: src.duckingOptIn === true,
    duckFactor: sanitizeDuckFactor(src.duckFactor, 0.55),
    voice: typeof src.voice === 'string' && /^[a-z0-9_-]{2,32}$/i.test(src.voice) ? src.voice.toLowerCase() : 'ash',
    model: typeof src.model === 'string' && /^[a-z0-9._-]{3,60}$/i.test(src.model) ? src.model : 'gpt-4o-mini-tts',
    // FF-128: automatic audio playback can never silently persist across restarts.
    automaticOptIn: false
  });
}

export function createFileAudioOutputStorage({ filePath = resolveDefaultAudioConfigPath() } = {}) {
  function readConfig() {
    try {
      if (!fs.existsSync(filePath)) return normalizeAudioConfig({});
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      return normalizeAudioConfig(parsed);
    } catch {
      return normalizeAudioConfig({});
    }
  }

  function writeConfig(patch = {}) {
    const current = readConfig();
    const merged = normalizeAudioConfig({
      ...current,
      ...(patch && typeof patch === 'object' ? patch : {}),
      automaticOptIn: false
    });
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({
      selectedId: merged.selectedId,
      selectedName: merged.selectedName,
      volume: merged.volume,
      duckingOptIn: merged.duckingOptIn,
      duckFactor: merged.duckFactor,
      voice: merged.voice,
      model: merged.model,
      updatedAtUtc: new Date().toISOString()
    }, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
    return merged;
  }

  return Object.freeze({
    filePath,
    read: async () => readConfig().selectedId,
    write: async (id, extra = {}) => {
      writeConfig({ selectedId: id, ...(extra && typeof extra === 'object' ? extra : {}) });
    },
    readConfig,
    writeConfig
  });
}
