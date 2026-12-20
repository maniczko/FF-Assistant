/** FF-126: fail-closed routing guard preventing TTS leakage into speakers or virtual loopback mics. */

const VIRTUAL_RX = /(?:vb-audio|\bcable\b|voicemeeter|blackhole|stereo\s*mix|what\s*u\s*hear|loopback|virtual\s*audio|steam\s*streaming|\bndi\b|virtual\s*desktop|cable\s*input|cable\s*output|miks\s*stereo)/i;
const HEADPHONES_RX = /(?:headphone|headset|earbud|airpods|s[\u0142l]uchawk|jabra|plantronics|\bpoly\b|\bbose\b|wh-\d|wf-\d|beats|\bbuds\b)/i;

export function classifyAudioEndpoint(device, { isCapture = false } = {}) {
  if (!device || typeof device !== 'object') return null;
  const id = String(device.id || device.Id || '').trim();
  const name = String(device.name || device.Name || '').trim();
  if (!id || !name) return null;
  const formFactor = Number.isInteger(device.formFactor)
    ? device.formFactor
    : (Number.isInteger(device.FormFactor) ? device.FormFactor : -1);
  const isVirtual = device.isVirtual === true || device.IsVirtual === true || VIRTUAL_RX.test(name);
  const isHeadphones = !isCapture && !isVirtual && (
    device.isHeadphones === true ||
    device.IsHeadphones === true ||
    formFactor === 3 ||
    formFactor === 5 ||
    formFactor === 6 ||
    HEADPHONES_RX.test(name)
  );
  const riskClass = isCapture
    ? (isVirtual ? 'capture_virtual_loopback' : 'capture_microphone')
    : (isVirtual ? 'blocked_virtual_loopback' : (isHeadphones ? 'safe_headphones' : 'caution_speakers'));
  return Object.freeze({
    id,
    name,
    isDefault: Boolean(device.isDefault ?? device.IsDefault),
    formFactor,
    isVirtual,
    isHeadphones,
    riskClass
  });
}

export function assessAudioRoutingSafety({
  selectedOutput,
  outputs = [],
  captureDevices = [],
  mode = 'manual',
  allowSpeakerManualTest = false
} = {}) {
  const selectedId = String(selectedOutput?.id || selectedOutput?.Id || '').trim();
  if (!selectedId) {
    return Object.freeze({ safe: false, code: 'output_not_selected', riskClass: 'unknown', reasons: ['Brak wybranego wyjścia audio.'] });
  }
  const normalizedOutputs = outputs.map(o => classifyAudioEndpoint(o)).filter(Boolean);
  const match = normalizedOutputs.find(o => o.id === selectedId) || classifyAudioEndpoint(selectedOutput);
  if (!match) {
    return Object.freeze({ safe: false, code: 'output_disconnected', riskClass: 'unknown', reasons: ['Wybrane wyjście audio jest niedostępne.'] });
  }

  const normalizedCaptures = captureDevices.map(c => classifyAudioEndpoint(c, { isCapture: true })).filter(Boolean);
  const virtualCapture = normalizedCaptures.find(c => c.riskClass === 'capture_virtual_loopback');
  const reasons = [];

  if (match.riskClass === 'blocked_virtual_loopback') {
    reasons.push(`Wybrane wyjście (${match.name}) to urządzenie wirtualne / loopback — ryzyko przekazania podpowiedzi wprost do mikrofonu rozmówców.`);
    return Object.freeze({ safe: false, code: 'virtual_loopback_risk', riskClass: match.riskClass, endpoint: match, reasons });
  }

  if (virtualCapture && virtualCapture.isDefault) {
    reasons.push(`Domyślny mikrofon systemowy (${virtualCapture.name}) to pętla wirtualna / Stereo Mix.`);
    return Object.freeze({ safe: false, code: 'virtual_loopback_risk', riskClass: match.riskClass, endpoint: match, reasons });
  }

  if (match.riskClass === 'caution_speakers') {
    reasons.push(`Wybrane wyjście (${match.name}) to głośniki/monitor, nie słuchawki — w rozmowie może nastąpić sprzężenie do mikrofonu.`);
    if (mode === 'automatic' || !allowSpeakerManualTest) {
      return Object.freeze({ safe: false, code: 'unsafe_audio_route', riskClass: match.riskClass, endpoint: match, reasons });
    }
    return Object.freeze({ safe: true, warning: 'caution_speakers', riskClass: match.riskClass, endpoint: match, reasons });
  }

  return Object.freeze({
    safe: true,
    code: null,
    riskClass: match.riskClass,
    endpoint: match,
    reasons: []
  });
}
