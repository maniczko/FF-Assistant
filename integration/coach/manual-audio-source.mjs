/**
 * FF-206: Manual Audio & Video File Source + Magic-Byte Container Validator & Pure-Node Duration Parser.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const SUPPORTED_AUDIO_EXTENSIONS = Object.freeze([
  '.wav', '.mp3', '.m4a', '.mp4', '.webm', '.ogg', '.pcm'
]);

export const MAX_FILES_API_BYTES = 100 * 1024 * 1024;
export const MAX_INLINE_AUDIO_BYTES = 12 * 1024 * 1024;

function parseWavBuffer(buf, totalFileSize = buf.length) {
  if (buf.length < 44) return { valid: false, reason: 'wav_header_too_short' };
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    return { valid: false, reason: 'invalid_wav_magic' };
  }
  let offset = 12;
  let fmt = null;
  let dataSize = 0;
  let dataOffset = -1;
  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;
    const next = bodyStart + chunkSize + (chunkSize % 2);
    if (chunkId === 'fmt ' && bodyStart + 16 <= buf.length) {
      fmt = {
        audioFormat: buf.readUInt16LE(bodyStart),
        channels: buf.readUInt16LE(bodyStart + 2),
        sampleRate: buf.readUInt32LE(bodyStart + 4),
        byteRate: buf.readUInt32LE(bodyStart + 8),
        bitsPerSample: buf.readUInt16LE(bodyStart + 14)
      };
    } else if (chunkId === 'data') {
      dataOffset = bodyStart;
      const effectiveTotal = Math.max(buf.length, Number(totalFileSize) || buf.length);
      dataSize = Math.min(chunkSize, Math.max(0, effectiveTotal - bodyStart));
    }
    if (next <= offset) break;
    offset = next;
  }
  if (!fmt || !fmt.sampleRate || !fmt.channels) {
    return { valid: false, reason: 'wav_missing_fmt_chunk' };
  }
  const effectiveByteRate = fmt.byteRate || (fmt.sampleRate * fmt.channels * ((fmt.bitsPerSample || 16) / 8));
  const durationMs = effectiveByteRate > 0 ? Math.round((dataSize / effectiveByteRate) * 1000) : 0;
  return {
    valid: true,
    format: 'wav',
    hasVideoTrack: false,
    channels: fmt.channels,
    sampleRateHz: fmt.sampleRate,
    bitsPerSample: fmt.bitsPerSample || 16,
    dataOffset,
    dataSize,
    durationMs
  };
}

const MPEG_V1_BITRATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const MPEG_V2_BITRATES = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
const MPEG_V1_RATES = [44100, 48000, 32000];
const MPEG_V2_RATES = [22050, 24000, 16000];
const MPEG_V25_RATES = [11025, 12000, 8000];

function parseMp3Metadata(buf, fileSizeBytes) {
  let offset = 0;
  if (buf.length >= 10 && buf.toString('ascii', 0, 3) === 'ID3') {
    const tagSize =
      ((buf[6] & 0x7f) << 21) |
      ((buf[7] & 0x7f) << 14) |
      ((buf[8] & 0x7f) << 7) |
      (buf[9] & 0x7f);
    offset = 10 + tagSize;
  }
  const scanLimit = Math.min(buf.length - 4, offset + 16384);
  for (let i = Math.min(offset, Math.max(0, buf.length - 4)); i <= scanLimit; i += 1) {
    if (buf[i] === 0xff && (buf[i + 1] & 0xe0) === 0xe0) {
      const versionBits = (buf[i + 1] >> 3) & 0x03;
      const layerBits = (buf[i + 1] >> 1) & 0x03;
      const bitrateIdx = (buf[i + 2] >> 4) & 0x0f;
      const srIdx = (buf[i + 2] >> 2) & 0x03;
      if (versionBits === 1 || layerBits === 0 || bitrateIdx === 0 || bitrateIdx === 15 || srIdx === 3) continue;
      const kbps = versionBits === 3 ? MPEG_V1_BITRATES[bitrateIdx] : MPEG_V2_BITRATES[bitrateIdx];
      const sr = versionBits === 3 ? MPEG_V1_RATES[srIdx] : (versionBits === 2 ? MPEG_V2_RATES[srIdx] : MPEG_V25_RATES[srIdx]);
      const modeBits = (buf[i + 3] >> 6) & 0x03;
      const channels = modeBits === 3 ? 1 : 2;
      if (kbps > 0 && sr > 0) {
        const audioBytes = Math.max(0, fileSizeBytes - i);
        const durationMs = Math.round((audioBytes * 8) / kbps);
        return {
          valid: true,
          format: 'mp3',
          hasVideoTrack: false,
          bitrateKbps: kbps,
          sampleRateHz: sr,
          channels,
          durationMs
        };
      }
    }
  }
  return { valid: false, reason: 'invalid_mp3_frames' };
}

function parseIsoBmff(buf, ext) {
  if (buf.length < 12 || buf.toString('ascii', 4, 8) !== 'ftyp') {
    return { valid: false, reason: 'invalid_mp4_ftyp_magic' };
  }
  let durationMs = null;
  let hasVideoTrack = ext === '.mp4';
  const walk = (start, end) => {
    let pos = start;
    while (pos + 8 <= end) {
      const size = buf.readUInt32BE(pos);
      const type = buf.toString('ascii', pos + 4, pos + 8);
      if (size < 8 || pos + size > end) break;
      if (type === 'moov' || type === 'trak' || type === 'mdia') {
        walk(pos + 8, pos + size);
      } else if (type === 'mvhd' && pos + 32 <= end) {
        const version = buf[pos + 8];
        if (version === 0 && pos + 28 <= end) {
          const timescale = buf.readUInt32BE(pos + 20);
          const duration = buf.readUInt32BE(pos + 24);
          if (timescale > 0) durationMs = Math.round((duration / timescale) * 1000);
        } else if (version === 1 && pos + 36 <= end) {
          const timescale = buf.readUInt32BE(pos + 28);
          const duration = Number(buf.readBigUInt64BE(pos + 32));
          if (timescale > 0) durationMs = Math.round((duration / timescale) * 1000);
        }
      } else if (type === 'hdlr' && pos + 20 <= end) {
        const handlerType = buf.toString('ascii', pos + 16, pos + 20);
        if (handlerType === 'vide') hasVideoTrack = true;
      }
      pos += size;
    }
  };
  walk(0, buf.length);
  return {
    valid: true,
    format: ext === '.mp4' ? 'mp4' : 'm4a',
    hasVideoTrack,
    durationMs: durationMs ?? 0
  };
}

export function inspectMediaBuffer(buf, ext, totalFileSize = buf.length) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    return { valid: false, reason: 'empty_audio_file' };
  }
  const normalizedExt = String(ext || '').toLowerCase();
  if (!SUPPORTED_AUDIO_EXTENSIONS.includes(normalizedExt)) {
    return { valid: false, reason: `unsupported_extension:${normalizedExt || 'none'}` };
  }

  if (normalizedExt === '.wav') return parseWavBuffer(buf, totalFileSize);
  if (normalizedExt === '.mp3') return parseMp3Metadata(buf, totalFileSize);
  if (normalizedExt === '.m4a' || normalizedExt === '.mp4') return parseIsoBmff(buf, normalizedExt);
  if (normalizedExt === '.ogg') {
    if (buf.length < 4 || buf.toString('ascii', 0, 4) !== 'OggS') {
      return { valid: false, reason: 'invalid_ogg_magic' };
    }
    return { valid: true, format: 'ogg', hasVideoTrack: false, durationMs: 0 };
  }
  if (normalizedExt === '.webm') {
    if (buf.length < 4 || buf[0] !== 0x1a || buf[1] !== 0x45 || buf[2] !== 0xdf || buf[3] !== 0xa3) {
      return { valid: false, reason: 'invalid_webm_ebml_magic' };
    }
    return { valid: true, format: 'webm', hasVideoTrack: false, durationMs: 0 };
  }
  if (normalizedExt === '.pcm') {
    if (buf.length < 320 || buf.length % 2 !== 0) {
      return { valid: false, reason: 'invalid_pcm_alignment' };
    }
    const sampleRateHz = 16000;
    const durationMs = Math.round((totalFileSize / (sampleRateHz * 2)) * 1000);
    return { valid: true, format: 'pcm', hasVideoTrack: false, sampleRateHz, channels: 1, durationMs };
  }
  return { valid: false, reason: 'unhandled_format' };
}

export function sha256FileSync(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const chunk = Buffer.allocUnsafe(65536);
    let read = 0;
    while ((read = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
      hash.update(chunk.subarray(0, read));
    }
    return hash.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}

export async function extractAudioTrackWithWmf({
  inputPath,
  outputWavPath,
  scriptPath = path.resolve('scripts/Convert-CoachMedia.ps1')
} = {}) {
  const { stdout } = await execFileAsync('powershell.exe', [
    '-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass',
    '-File', scriptPath,
    '-InputPath', path.resolve(inputPath),
    '-OutputPath', path.resolve(outputWavPath),
    '-Json'
  ], { encoding: 'utf8', timeout: 120_000 });
  return JSON.parse(String(stdout || '{}').trim());
}

export function ingestManualMediaFile({
  filePath,
  durationMsOverride = null,
  requireSupported = true
} = {}) {
  if (!filePath || typeof filePath !== 'string') {
    throw Error('media_path_required');
  }
  const absPath = path.resolve(filePath);
  if (!fs.existsSync(absPath)) {
    throw Error(`media_file_not_found:${path.basename(absPath)}`);
  }
  const stat = fs.statSync(absPath);
  if (!stat.isFile() || stat.size === 0) {
    throw Error('empty_audio_file');
  }
  const ext = path.extname(absPath).toLowerCase();
  const headerSliceSize = Math.min(stat.size, 2 * 1024 * 1024);
  const fd = fs.openSync(absPath, 'r');
  let headBuf;
  try {
    headBuf = Buffer.allocUnsafe(headerSliceSize);
    fs.readSync(fd, headBuf, 0, headerSliceSize, 0);
  } finally {
    fs.closeSync(fd);
  }

  const parsed = inspectMediaBuffer(headBuf, ext, stat.size);
  if (!parsed.valid) {
    if (requireSupported) throw Error(parsed.reason || 'invalid_media_container');
    return { valid: false, reason: parsed.reason };
  }

  const durationMs = Number.isFinite(durationMsOverride) && durationMsOverride > 0
    ? durationMsOverride
    : (parsed.durationMs || 0);
  const contentSha256 = sha256FileSync(absPath);

  return {
    valid: true,
    filePath: absPath,
    fileName: path.basename(absPath),
    ext,
    format: parsed.format,
    sizeBytes: stat.size,
    sizeMiB: Number((stat.size / (1024 * 1024)).toFixed(3)),
    durationMs,
    durationMinutes: Number((durationMs / 60000).toFixed(3)),
    sampleRateHz: parsed.sampleRateHz || 16000,
    channels: parsed.channels || 1,
    hasVideoTrack: Boolean(parsed.hasVideoTrack),
    requiresFilesApiUpload: stat.size > MAX_INLINE_AUDIO_BYTES,
    exceedsMaxFilesApi: stat.size > MAX_FILES_API_BYTES,
    contentSha256
  };
}
