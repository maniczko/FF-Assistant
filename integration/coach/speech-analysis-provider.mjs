/**
 * FF-207: SpeechAnalysisProvider abstraction, Astra/Terra/Mock providers,
 * pause-aware <=20 min clip splitter with offset mapping, and DELETE /v1/files/{id} retry queue.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { MAX_INLINE_AUDIO_BYTES, MAX_FILES_API_BYTES } from './manual-audio-source.mjs';

const OPENAI_FILES_URL = 'https://api.openai.com/v1/files';
const OPENAI_RESPONSES_URL = 'https://api.openai.com/v1/responses';
const OPENAI_BATCHES_URL = 'https://api.openai.com/v1/batches';

export function buildOpenAiBatchJsonl({
  customId = crypto.randomUUID(),
  url = '/v1/responses',
  body
} = {}) {
  return `${JSON.stringify({ custom_id: String(customId), method: 'POST', url, body })}\n`;
}

export function splitAudioIntoClips({
  durationMs,
  pauseRangesMs = [],
  maxClipMinutes = 20,
  targetClipMinutes = 8,
  minClipMinutes = 2
} = {}) {
  const totalMs = Math.max(0, Math.round(Number(durationMs) || 0));
  if (totalMs <= 0) return [];
  const maxMs = Math.round(maxClipMinutes * 60_000);
  const targetMs = Math.min(maxMs, Math.round(targetClipMinutes * 60_000));
  const minMs = Math.round(minClipMinutes * 60_000);

  if (totalMs <= maxMs) {
    return [{
      clipIndex: 0,
      startMs: 0,
      endMs: totalMs,
      durationMs: totalMs,
      toOriginalMs: offset => Math.max(0, Math.min(totalMs, Math.round(offset)))
    }];
  }

  const pauseMidpoints = [...(Array.isArray(pauseRangesMs) ? pauseRangesMs : [])]
    .filter(p => Number.isFinite(p?.startMs) && Number.isFinite(p?.endMs) && p.endMs >= p.startMs)
    .map(p => Math.round((p.startMs + p.endMs) / 2))
    .sort((a, b) => a - b);

  const clips = [];
  let cursor = 0;
  let clipIndex = 0;

  while (cursor < totalMs) {
    const remaining = totalMs - cursor;
    if (remaining <= maxMs) {
      const start = cursor;
      const end = totalMs;
      clips.push({
        clipIndex,
        startMs: start,
        endMs: end,
        durationMs: end - start,
        toOriginalMs: offset => start + Math.max(0, Math.round(offset))
      });
      break;
    }

    const idealEnd = cursor + targetMs;
    const hardEnd = cursor + maxMs;
    const minEnd = cursor + minMs;

    const candidatePauses = pauseMidpoints.filter(mp => mp >= minEnd && mp <= hardEnd);
    let splitPoint = hardEnd;
    if (candidatePauses.length) {
      candidatePauses.sort((a, b) => Math.abs(a - idealEnd) - Math.abs(b - idealEnd));
      splitPoint = candidatePauses[0];
    } else {
      splitPoint = Math.min(hardEnd, idealEnd);
    }

    const start = cursor;
    clips.push({
      clipIndex,
      startMs: start,
      endMs: splitPoint,
      durationMs: splitPoint - start,
      toOriginalMs: offset => start + Math.max(0, Math.round(offset))
    });
    cursor = splitPoint;
    clipIndex += 1;
  }

  return clips;
}

export class FileDeleteRetryQueue {
  constructor({ queuePath } = {}) {
    this.queuePath = queuePath ? path.resolve(queuePath) : null;
    this.items = new Map();
    if (this.queuePath && fs.existsSync(this.queuePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.queuePath, 'utf8'));
        for (const item of Array.isArray(parsed) ? parsed : []) {
          if (item?.fileId) this.items.set(item.fileId, item);
        }
      } catch {}
    }
  }

  _persist() {
    if (!this.queuePath) return;
    fs.mkdirSync(path.dirname(this.queuePath), { recursive: true });
    fs.writeFileSync(this.queuePath, JSON.stringify([...this.items.values()], null, 2), { encoding: 'utf8', mode: 0o600 });
  }

  enqueue(fileId, reason = 'delete_failed') {
    if (!fileId) return;
    const prev = this.items.get(fileId) || { fileId, attempts: 0, createdAtUtc: new Date().toISOString() };
    this.items.set(fileId, {
      ...prev,
      lastReason: String(reason).slice(0, 120),
      updatedAtUtc: new Date().toISOString()
    });
    this._persist();
  }

  listPending() {
    return [...this.items.values()];
  }

  async flush({ apiKey, fetchImpl = globalThis.fetch } = {}) {
    const results = [];
    for (const item of [...this.items.values()]) {
      try {
        const res = await fetchImpl(`${OPENAI_FILES_URL}/${encodeURIComponent(item.fileId)}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${apiKey}` }
        });
        if (res.ok || res.status === 404) {
          this.items.delete(item.fileId);
          results.push({ fileId: item.fileId, deleted: true, status: res.status });
        } else {
          item.attempts += 1;
          item.lastReason = `http_${res.status}`;
          this.items.set(item.fileId, item);
          results.push({ fileId: item.fileId, deleted: false, status: res.status });
        }
      } catch {
        item.attempts += 1;
        item.lastReason = 'network_error';
        this.items.set(item.fileId, item);
        results.push({ fileId: item.fileId, deleted: false, status: 0 });
      }
    }
    this._persist();
    return results;
  }
}

function isolateUntrustedTranscript(text) {
  const safe = String(text ?? '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/<\/?SOURCE_TEXT>/gi, '[TAG_STRIPPED]');
  return `<SOURCE_TEXT>\n${safe}\n</SOURCE_TEXT>`;
}

export class MockOfflineProvider {
  constructor({ modelId = 'mock-offline-coach' } = {}) {
    this.modelId = modelId;
    this.providerName = 'mock_offline';
  }

  async analyze({
    mode = 'audio_plus_transcript',
    transcriptText = '',
    acousticMetrics = null,
    speakerLabel = 'Iwo',
    language = 'pl',
    clip = null
  } = {}) {
    const firstQuote = String(transcriptText || '')
      .split(/\r?\n/)
      .map(l => l.trim())
      .find(l => l.length > 10 && !/^</.test(l)) || '';

    const hasAudio = mode !== 'text_only' && mode !== 'pdf_only';
    return {
      provider: this.providerName,
      modelId: this.modelId,
      mode,
      usage: { input_tokens: Math.max(120, Math.round(transcriptText.length / 4)), output_tokens: 420 },
      rawReport: {
        schemaVersion: '1.0',
        isSimulation: true,
        mode,
        language,
        speakerLabel,
        executiveCoach: {
          overallScore: 3.8,
          summary: firstQuote ? 'Tryb symulacji offline: brak analizy chmurowej AI — podgląd oparty wyłącznie o reguły lokalne.' : 'Tryb symulacji offline: brak pełnego kontekstu wypowiedzi.',
          recommendedFrameworks: ['BLUF', 'PREP', 'PIRD'],
          dimensions: {
            clarity: 3.7,
            conciseness: 3.4,
            executivePresence: 4.0,
            decisionCommunication: 3.8
          },
          rewrites: firstQuote
            ? [{
                timestampMs: clip?.startMs ?? 0,
                originalUtterance: firstQuote,
                improvedExecutiveVersion: 'Rekomenduję [konkretna decyzja] do [termin], ponieważ [wpływ na SLA/budżet]. (Szablon BLUF — pełne przepisanie dostępne po podłączeniu OpenAI)',
                framework: 'BLUF',
                weaknessReason: 'Brak jednoznacznej rekomendacji i prośby o decyzję w pierwszym zdaniu (podgląd offline).',
                rationale: 'Prowadzenie od głównej decyzji i wpływu skraca czas spotkania.'
              }]
            : []
        },
        voiceCoach: hasAudio
          ? {
              status: acousticMetrics ? 'evaluated' : 'not_evaluated',
              unavailableReason: acousticMetrics ? null : 'offline_simulation_no_dsp',
              objectiveMeasurements: acousticMetrics
                ? {
                    paceWpm: acousticMetrics.paceWpm ?? null,
                    avgPauseMs: acousticMetrics.avgPauseMs ?? null,
                    pitchMeanHz: acousticMetrics.pitchMeanHz ?? null,
                    dynamicRangeDb: acousticMetrics.dynamicRangeDb ?? null,
                    fillerWordCount: acousticMetrics.fillerWordCount ?? null
                  }
                : null,
              subjectiveObservations: {
                dictionScore: null,
                intonationScore: null,
                sentenceEndingsQualityScore: null,
                notes: ['Tryb symulacji offline — brak oceny jakościowej przez AI; dostępne są wyłącznie lokalne pomiary DSP z pliku audio.']
              }
            }
          : {
              status: 'not_evaluated',
              unavailableReason: mode === 'pdf_only' ? 'pdf_only_mode' : 'text_only_mode',
              objectiveMeasurements: null,
              subjectiveObservations: null
            },
        englishCoach: language === 'en' ? { status: 'evaluated', items: [] } : { status: 'not_applicable', items: [] },
        polishCoach: language === 'pl' ? {
          overallScore: 3.9,
          dictionScore: 4.0,
          clarityScore: 3.8,
          corpSpeakCount: 0,
          observations: ['Czytelna struktura zdan, ogranicz wtrącenia z angielskiego tam gdzie polski odpowiednik jest precyzyjniejszy.']
        } : { status: 'not_applicable' },
        meetingPerformanceCoach: {
          overallScore: 3.9,
          goalAchieved: true,
          ownersAssigned: true,
          deadlinesSpecified: false,
          estimatedWasteMinutes: 5,
          estimatedWasteCostPln: Number(((5 / 60) * 140).toFixed(2))
        },
        postMeetingSummary: {
          topImprovements: ['BLUF na starcie wypowiedzi', 'Domkniecie terminow wlascicieli', 'Utrzymanie tempa koncowego'],
          topActions: ['Rozpocznij kolejne statusy od 1 zdania rekomendacji', 'Potwierdzaj date przy kazdym tasku', 'Zrob 5-minutowe cwiczenie dykcyjne'],
          nextDayDrill: 'Przeformuluj rekomendacje projektowa w schemacie BLUF (max 30 sekund).',
          confidenceScore: 0.86
        }
      }
    };
  }
}

export class TerraTextProvider {
  constructor({ apiKey, modelId = 'gpt-6.1-terra', fetchImpl = globalThis.fetch, timeoutMs = 120000 } = {}) {
    if (!apiKey) throw Error('openai_api_key_required');
    this.providerName = 'openai_terra';
    this.apiKey = apiKey.trim();
    this.modelId = modelId;
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  async analyze({ transcriptText = '', instruction = '', responseSchema = null, maxTokens = 6000 } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const makePayload = (tokenCap, conciseRetry = false) => {
      const baseInstr = instruction || 'Analyze communication strictly from SOURCE_TEXT and output JSON.';
      const effectiveInstr = conciseRetry
        ? `${baseInstr}\nWAŻNE: Zmieść cały kompletny obiekt JSON zwięźle i bez powtórzeń (max 3 zwięzłe punkty na listę), aby nie przekroczyć limitu tokenów.`
        : baseInstr;
      const p = {
        model: this.modelId,
        store: false,
        max_output_tokens: tokenCap,
        input: [
          { role: 'developer', content: effectiveInstr },
          { role: 'user', content: isolateUntrustedTranscript(transcriptText) }
        ]
      };
      if (responseSchema) {
        p.text = { format: { type: 'json_schema', name: 'coach_report', schema: responseSchema, strict: true } };
      } else {
        p.text = { format: { type: 'json_object' } };
      }
      return p;
    };
    const sumUsage = (a, b) => {
      if (!a && !b) return null;
      return {
        input_tokens: Number(a?.input_tokens || 0) + Number(b?.input_tokens || 0),
        output_tokens: Number(a?.output_tokens || 0) + Number(b?.output_tokens || 0),
        total_tokens: Number(a?.total_tokens || 0) + Number(b?.total_tokens || 0)
      };
    };
    try {
      const firstCap = Math.max(2000, Math.round(Number(maxTokens) || 6000));
      const postOnce = async (payload) => {
        const res = await this.fetchImpl(OPENAI_RESPONSES_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.apiKey}`
          },
          body: JSON.stringify(payload),
          signal: controller.signal
        });
        if (!res.ok) {
          const err = Error(`openai_http_${res.status}`);
          err.httpStatus = res.status;
          if (res.status === 429) err.errorCode = 'insufficient_quota';
          throw err;
        }
        return res.json();
      };

      let data = await postOnce(makePayload(firstCap, false));
      let totalUsage = data?.usage ?? null;
      if (data?.status === 'incomplete' && (!data?.incomplete_details?.reason || data.incomplete_details.reason === 'max_output_tokens')) {
        const retryCap = Math.min(10000, Math.max(firstCap + 2500, Math.round(firstCap * 1.6)));
        data = await postOnce(makePayload(retryCap, true));
        totalUsage = sumUsage(totalUsage, data?.usage ?? null);
      }
      if (data?.status === 'incomplete') {
        const err = Error('incomplete_response');
        err.reason = data?.incomplete_details?.reason || 'max_output_tokens';
        throw err;
      }
      const textOut = data?.output_text ||
        data?.output?.flatMap(o => o?.content || []).find(c => typeof c?.text === 'string')?.text ||
        '{}';
      return {
        provider: 'openai_terra',
        modelId: this.modelId,
        mode: 'text_only',
        usage: totalUsage,
        rawReport: JSON.parse(textOut)
      };
    } catch (err) {
      if (err?.name === 'AbortError' || /aborted/i.test(String(err?.message || ''))) {
        const timeoutErr = Error('ai_request_timeout');
        timeoutErr.errorCode = 'ai_request_timeout';
        throw timeoutErr;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}

export class AstraAudioProvider {
  constructor({
    apiKey,
    modelId = 'gpt-6.3-astra',
    fetchImpl = globalThis.fetch,
    deleteQueue = new FileDeleteRetryQueue(),
    timeoutMs = 240000
  } = {}) {
    if (!apiKey) throw Error('openai_api_key_required');
    this.providerName = 'openai_astra';
    this.apiKey = apiKey.trim();
    this.modelId = modelId;
    this.fetchImpl = fetchImpl;
    this.deleteQueue = deleteQueue;
    this.timeoutMs = timeoutMs;
  }

  async _uploadBuffer({ bytes, filename, purpose = 'user_data', contentType = 'application/octet-stream' }) {
    if (bytes.length > MAX_FILES_API_BYTES) {
      throw Error('audio_exceeds_100mb_limit');
    }
    const form = new FormData();
    form.append('purpose', purpose);
    form.append('file', new Blob([bytes], { type: contentType }), filename);

    const res = await this.fetchImpl(OPENAI_FILES_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.apiKey}` },
      body: form
    });
    if (!res.ok) {
      const err = Error(`openai_file_upload_http_${res.status}`);
      err.httpStatus = res.status;
      throw err;
    }
    const body = await res.json();
    if (!body?.id) throw Error('openai_file_upload_missing_id');
    return body.id;
  }

  async _uploadFile(filePath, { purpose = 'user_data' } = {}) {
    const bytes = fs.readFileSync(filePath);
    return this._uploadBuffer({
      bytes,
      filename: path.basename(filePath),
      purpose
    });
  }

  async _deleteFile(fileId) {
    if (!fileId) return { deleted: true };
    try {
      const res = await this.fetchImpl(`${OPENAI_FILES_URL}/${encodeURIComponent(fileId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${this.apiKey}` }
      });
      if (!res.ok && res.status !== 404) {
        this.deleteQueue.enqueue(fileId, `http_${res.status}`);
        return { deleted: false, queuedForRetry: true, status: res.status };
      }
      return { deleted: true, status: res.status };
    } catch (err) {
      this.deleteQueue.enqueue(fileId, err?.message || 'network_error');
      return { deleted: false, queuedForRetry: true };
    }
  }

  async getBatchStatus(batchId) {
    const res = await this.fetchImpl(`${OPENAI_BATCHES_URL}/${encodeURIComponent(batchId)}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${this.apiKey}` }
    });
    if (!res.ok) {
      const err = Error(`openai_batch_http_${res.status}`);
      err.httpStatus = res.status;
      throw err;
    }
    return res.json();
  }

  async analyzeAudioPlan({plan, inputFor, mode, checkCancel}) {
    const {combineAudio}=await import('./audio-review.mjs');
    const collector={lines:[],uploads:[]}, results=[];
    let handedOff=false;
    try {
      for(const clip of plan) {
        checkCancel();
        const result=await this.analyzeAudioClip({...inputFor(clip),mode,customId:clip.id,
          maxTokens:clip.limit,collector:mode==='batch'?collector:null,submit:clip===plan.at(-1)});
        if(result.queued){
          handedOff=true;
          return {...result,plan,uploadedFileIds:collector.uploads};
        }
        results.push({...result,clip});
      }
      return {provider:this.providerName,modelId:this.modelId,...combineAudio(results)};
    } catch(err) {
      if(results.length && mode!=='batch') {
        err.partialUsage=combineAudio(results).usage;
        err.partialAudio=true;
      }
      throw err;
    } finally {
      if(!handedOff)for(const id of collector.uploads)await this._deleteFile(id);
    }
  }

  async fetchBatchResult({ batchId, inputFileId = null, uploadedFileId = null, uploadedFileIds=[],plan=null } = {}) {
    const batchObj = await this.getBatchStatus(batchId);
    const status = String(batchObj?.status || '');
    const cleanup=new Set([inputFileId,uploadedFileId,...uploadedFileIds,batchObj.output_file_id,batchObj.error_file_id]);
    if (['failed', 'expired', 'cancelled'].includes(status)|| (status==='completed'&&!batchObj.output_file_id)) {
      for (const fid of cleanup) {
        if (fid) await this._deleteFile(fid);
      }
      return { completed: false, terminal: true, status, batchId, errors: batchObj?.errors || null };
    }
    if (status !== 'completed' || !batchObj?.output_file_id) {
      return { completed: false, terminal: false, status, batchId };
    }

    const contentRes = await this.fetchImpl(`${OPENAI_FILES_URL}/${encodeURIComponent(batchObj.output_file_id)}/content`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${this.apiKey}` }
    });
    if (!contentRes.ok) {
      const err = Error(`openai_batch_output_http_${contentRes.status}`);
      err.httpStatus = contentRes.status;
      throw err;
    }
    const rawJsonl = await contentRes.text();
    try {
      const lines=rawJsonl.trim().split(/\r?\n/).filter(Boolean).map(l=>JSON.parse(l));
      const byId=new Map(lines.map(row=>[row.custom_id,row]));
      if(!lines.length||byId.size!==lines.length)throw Error('invalid_batch_rows');
      const decode=row=>{
        const body=row?.response?.body||row?.response||row;
        if(!row||row.error||row.response?.status_code>=400||body?.status==='incomplete'||body?.error)throw Error('invalid_batch_clip');
        const txt=body.output_text||body.output?.flatMap(x=>x.content||[]).find(x=>typeof x.text==='string')?.text;
        if(!txt)throw Error('empty_audio_response');
        return {rawReport:JSON.parse(txt),modelId:body.model||this.modelId,responseId:body.id,usage:body.usage??null,audioInputConfirmed:true,estimatedTextInputTokens:4700};
      };
      const common={completed:true,batchId,provider:'openai_astra_batch',modelId:this.modelId,mode:'audio_plus_transcript'};
      if(!plan?.length)return {...common,...decode(lines[0])};
      if(plan.length!==lines.length||plan.some(c=>!byId.has(c.id)))throw Error('batch_clip_missing');
      const {combineAudio}=await import('./audio-review.mjs');
      return {...common,...combineAudio(plan.map(clip=>({clip,...decode(byId.get(clip.id))})))};
    } catch {
      return {completed:false,terminal:true,status:'incomplete_audio_batch',batchId};
    } finally {
      for(const fid of cleanup)if(fid)await this._deleteFile(fid);
    }
  }

  async analyzeAudioClip({
    filePath, bytes=null, secondTake=null, maxTokens=6000, collector=null, submit=true, customId=crypto.randomUUID(),
    transcriptText = '',
    instruction = '',
    mode = 'sync',
    responseSchema = null
  } = {}) {
    const stat = bytes ? {size:bytes.length} : fs.statSync(filePath);
    if (stat.size > MAX_FILES_API_BYTES) {
      throw Error('audio_exceeds_100mb_limit');
    }

    let uploadedFileId = null;
    let batchInputFileId = null;
    let keepUploadedForAsyncBatch = false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      let audioPart;
      if (stat.size <= MAX_INLINE_AUDIO_BYTES) {
        const b64 = (bytes||fs.readFileSync(filePath)).toString('base64');
        const ext = bytes ? 'wav' : path.extname(filePath).toLowerCase().replace('.', '') || 'wav';
        const mimeMap = {
          wav: 'audio/wav',
          mp3: 'audio/mpeg',
          mpeg: 'audio/mpeg',
          ogg: 'audio/ogg',
          webm: 'audio/webm',
          m4a: 'audio/mp4',
          mp4: 'audio/mp4'
        };
        const mime = mimeMap[ext] || 'audio/wav';
        audioPart = {
          type: 'input_audio',
          audio_url: `data:${mime};base64,${b64}`
        };
      } else {
        uploadedFileId = bytes ? await this._uploadBuffer({bytes,filename:'clip.wav',contentType:'audio/wav'}) :
          await this._uploadFile(filePath, { purpose: 'user_data' });
        if(collector)collector.uploads.push(uploadedFileId);
        audioPart = {
          type: 'input_audio',
          file_id: uploadedFileId
        };
      }

      const contentParts = [audioPart];
      if(secondTake)contentParts.push({type:'input_audio',audio_url:'data:audio/wav;base64,'+secondTake.toString('base64')});
      if (transcriptText) {
        contentParts.push({ type: 'input_text', text: isolateUntrustedTranscript(transcriptText) });
      }

      const bodyPayload = {
        model: this.modelId,
        store: false,
        max_output_tokens: maxTokens,
        input: [
          {
            role: 'developer',
            content: instruction || 'Analyze executive speech, voice prosody, and language cleanly in JSON.'
          },
          {
            role: 'user',
            content: contentParts
          }
        ]
      };
      if (responseSchema) {
        bodyPayload.text = { format: { type: 'json_schema', name: 'coach_report', schema: responseSchema, strict: true } };
      } else {
        bodyPayload.text = { format: { type: 'json_object' } };
      }

      if (mode === 'batch') {
        const line = buildOpenAiBatchJsonl({ customId, url: '/v1/responses', body: bodyPayload });
        if(collector)collector.lines.push(line);
        if(!submit)return {prepared:true};
        const jsonl=collector?collector.lines.join(''):line;
        if(Buffer.byteLength(jsonl)>190*1024*1024)throw Error('batch_input_too_large');
        batchInputFileId = await this._uploadBuffer({
          bytes: Buffer.from(jsonl, 'utf8'),
          filename: `coach-batch-${customId}.jsonl`,
          purpose: 'batch',
          contentType: 'application/jsonl'
        });
        const batchRes = await this.fetchImpl(OPENAI_BATCHES_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.apiKey}`
          },
          body: JSON.stringify({
            input_file_id: batchInputFileId,
            endpoint: '/v1/responses',
            completion_window: '24h'
          }),
          signal: controller.signal
        });
        if (!batchRes.ok) {
          const err = Error(`openai_batch_http_${batchRes.status}`);
          err.httpStatus = batchRes.status;
          throw err;
        }
        const batchObj = await batchRes.json();
        keepUploadedForAsyncBatch = true;
        return {
          provider: 'openai_astra_batch',
          modelId: this.modelId,
          mode: 'audio_plus_transcript',
          queued: true,
          customId,
          batchId: batchObj.id,
          batchStatus: batchObj.status || 'validating',
          inputFileId: batchInputFileId,
          uploadedFileId
        };
      }

      const res = await this.fetchImpl(OPENAI_RESPONSES_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`
        },
        body: JSON.stringify(bodyPayload),
        signal: controller.signal
      });
      if (!res.ok) {
        const err = Error(`openai_http_${res.status}`);
        err.httpStatus = res.status;
        if (res.status === 429) {
          try {
            const detail = await res.json();
            if (detail?.error?.code === 'insufficient_quota') err.errorCode = 'insufficient_quota';
          } catch {}
        }
        throw err;
      }
      const resp = await res.json();
      if (resp?.status === 'incomplete') {
        const err = Error('incomplete_response');
        err.reason = resp?.incomplete_details?.reason || 'max_output_tokens';
        throw err;
      }
      const textOut = resp?.output_text ||
        resp?.output?.flatMap(o => o?.content || []).find(c => typeof c?.text === 'string')?.text ||
        '{}';
      return {
        provider: 'openai_astra',
        modelId: resp.model||this.modelId,responseId:resp.id,
        mode: transcriptText ? 'audio_plus_transcript' : 'audio_only',
        usage: resp?.usage ?? null,
        audioInputConfirmed: true,
        estimatedTextInputTokens: Math.ceil(((instruction || '').length + (transcriptText || '').length) / 2.8),
        rawReport: JSON.parse(textOut)
      };
    } catch (err) {
      if (err?.name === 'AbortError' || /aborted/i.test(String(err?.message || ''))) {
        const timeoutErr = Error('ai_request_timeout');
        timeoutErr.errorCode = 'ai_request_timeout';
        throw timeoutErr;
      }
      throw err;
    } finally {
      clearTimeout(timer);
      if (!keepUploadedForAsyncBatch) {
        if (uploadedFileId && !collector) {
          await this._deleteFile(uploadedFileId);
        }
        if (batchInputFileId) {
          await this._deleteFile(batchInputFileId);
        }
      }
    }
  }
}
