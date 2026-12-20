/**
 * FF-209: Tenant-Isolated AES-256-GCM Vault, Consent Gates & Retention Policy.
 * Isolates OneDynamics, Alfavox and Prywatne profiles physically & cryptographically.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const ALLOWED_PROFILES = Object.freeze(['onedynamics', 'alfavox', 'prywatne']);

const SECRET_TOKEN_RE = /sk-(?:proj|live|svcacct)-[A-Za-z0-9_-]{8,}|secret_[A-Za-z0-9_-]{10,}|ntn_[A-Za-z0-9_-]{10,}/gi;

export function normalizeProfileId(rawProfile) {
  const s = String(rawProfile || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  if (s === 'onedynamics' || s === '1d') return 'onedynamics';
  if (s === 'alfavox') return 'alfavox';
  if (s === 'prywatne' || s === 'private' || s === 'personal') return 'prywatne';
  return null;
}

export function deriveProfileKey(masterSecret, profileId) {
  const norm = normalizeProfileId(profileId);
  if (!norm) throw Error(`unknown_profile:${profileId}`);
  return crypto.hkdfSync(
    'sha256',
    Buffer.from(String(masterSecret), 'utf8'),
    Buffer.from(`ff-coach-profile:${norm}`, 'utf8'),
    Buffer.from('aes-256-gcm-tenant-vault-v1', 'utf8'),
    32
  );
}

export function redactLogPayload(obj) {
  const json = typeof obj === 'string' ? obj : JSON.stringify(obj);
  return json
    .replace(SECRET_TOKEN_RE, '[REDACTED_TOKEN]')
    .slice(0, 600);
}

export class CoachProfileVault {
  constructor({ rootDir, masterSecret } = {}) {
    if (!rootDir) throw Error('vault_root_dir_required');
    if (!masterSecret || String(masterSecret).length < 16) throw Error('vault_master_secret_too_short');
    this.rootDir = path.resolve(rootDir);
    this.masterSecret = String(masterSecret);
    this.events = [];
  }

  _profileDir(profileId) {
    const norm = normalizeProfileId(profileId);
    if (!norm) throw Error(`invalid_profile:${profileId}`);
    return path.join(this.rootDir, 'profiles', norm);
  }

  _logEvent(type, meta = {}) {
    // Strictly never store transcriptText, prompts or tokens in telemetry log
    const cleanMeta = { ...meta };
    delete cleanMeta.transcriptText;
    delete cleanMeta.audioBytes;
    delete cleanMeta.apiKey;
    this.events.push({
      atUtc: new Date().toISOString(),
      type,
      meta: JSON.parse(redactLogPayload(cleanMeta))
    });
  }

  checkProcessingPermission({
    profileId,
    recordingConsent = false,
    cloudAiAuthorized = false,
    targetDestination = 'local'
  } = {}) {
    const norm = normalizeProfileId(profileId);
    if (!norm) return { allowed: false, reason: 'ambiguous_or_unknown_profile' };
    if (!recordingConsent) return { allowed: false, reason: 'missing_recording_consent' };
    if (targetDestination === 'cloud_ai' && !cloudAiAuthorized) {
      return { allowed: false, reason: 'missing_cloud_ai_authorization' };
    }
    if ((norm === 'onedynamics' || norm === 'alfavox') && targetDestination === 'personal_cloud') {
      return { allowed: false, reason: 'work_data_to_personal_cloud_forbidden' };
    }
    return { allowed: true, profileId: norm };
  }

  saveEncryptedRecord({ profileId, kind = 'reports', recordId, payload }) {
    const norm = normalizeProfileId(profileId);
    if (!norm) throw Error(`invalid_profile:${profileId}`);
    if (!recordId) throw Error('record_id_required');
    const dir = path.join(this._profileDir(norm), kind);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

    const key = deriveProfileKey(this.masterSecret, norm);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();

    const envelope = {
      v: 1,
      profileId: norm,
      iv: iv.toString('base64'),
      tag: authTag.toString('base64'),
      data: ciphertext.toString('base64')
    };
    const safeFile = `${String(recordId).replace(/[^a-zA-Z0-9._-]/g, '_')}.enc.json`;
    const filePath = path.join(dir, safeFile);
    fs.writeFileSync(filePath, JSON.stringify(envelope), { encoding: 'utf8', mode: 0o600 });
    this._logEvent('vault.write', { profileId: norm, kind, recordId: safeFile });
    return filePath;
  }

  readEncryptedRecord({ profileId, kind = 'reports', recordId }) {
    const norm = normalizeProfileId(profileId);
    if (!norm) throw Error(`invalid_profile:${profileId}`);
    const safeFile = `${String(recordId).replace(/[^a-zA-Z0-9._-]/g, '_')}.enc.json`;
    const filePath = path.join(this._profileDir(norm), kind, safeFile);
    if (!fs.existsSync(filePath)) return null;

    const envelope = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (envelope.profileId !== norm) {
      throw Error('cross_profile_vault_tamper_detected');
    }
    const key = deriveProfileKey(this.masterSecret, norm);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
    const dec = Buffer.concat([
      decipher.update(Buffer.from(envelope.data, 'base64')),
      decipher.final()
    ]);
    return JSON.parse(dec.toString('utf8'));
  }

  listProfileRecordIds({ profileId, kind = 'reports' }) {
    const dir = path.join(this._profileDir(profileId), kind);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
      .filter(f => f.endsWith('.enc.json'))
      .map(f => f.replace(/\.enc\.json$/, ''));
  }

  purgeExpiredFiles({ mediaDir, retentionDays = 7, nowMs = Date.now() } = {}) {
    if (!mediaDir || !fs.existsSync(mediaDir)) return { deletedCount: 0 };
    const maxAgeMs = Math.max(0, Number(retentionDays)) * 86_400_000;
    let deletedCount = 0;
    for (const entry of fs.readdirSync(mediaDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const fullPath = path.join(mediaDir, entry.name);
      const stat = fs.statSync(fullPath);
      if (maxAgeMs === 0 || (nowMs - stat.mtimeMs) >= maxAgeMs) {
        fs.unlinkSync(fullPath);
        deletedCount += 1;
      }
    }
    this._logEvent('vault.purge_media', { deletedCount, retentionDays });
    return { deletedCount };
  }

  deleteEncryptedRecord({ profileId, kind = 'reports', recordId }) {
    const norm = normalizeProfileId(profileId);
    if (!norm) throw Error(`invalid_profile:${profileId}`);
    const safeFile = `${String(recordId).replace(/[^a-zA-Z0-9._-]/g, '_')}.enc.json`;
    fs.rmSync(path.join(this._profileDir(norm), kind, safeFile), { force: true });
  }

  deleteMeetingData({ profileId, meetingId }) {
    const norm = normalizeProfileId(profileId);
    if (!norm) throw Error(`invalid_profile:${profileId}`);
    let removed = 0;
    for (const kind of ['reports', 'transcripts', 'audio', 'jobs']) {
      const dir = path.join(this._profileDir(norm), kind);
      if (!fs.existsSync(dir)) continue;
      const prefix = String(meetingId).replace(/[^a-zA-Z0-9._-]/g, '_');
      for (const file of fs.readdirSync(dir)) {
        if (file.startsWith(prefix)) {
          fs.unlinkSync(path.join(dir, file));
          removed += 1;
        }
      }
    }
    this._logEvent('vault.delete_meeting', { profileId: norm, removed });
    return { removed };
  }
}
