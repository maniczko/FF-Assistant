import { mkdir, readFile, rename, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { catalogRow, parseContent, resolveCatalog } from './meetings.mjs';
import { extractRichTextPlain } from '../notion/fireflies-note-parser.mjs';

export function privateStore(folder, token, config) {
  const key = createHash('sha256').update('FF calendar v1\0').update(token).digest();
  const scope = createHash('sha256').update(key).update(JSON.stringify(config)).digest('hex');
  const root = join(folder, scope);
  let queue = Promise.resolve();
  return {
    async read(name) {
      try {
        const bytes = await readFile(join(root, name));
        const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0,12));
        cipher.setAuthTag(bytes.subarray(12,28));
        return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]).toString());
      } catch (e) { if (e.code === 'ENOENT') return null; throw Error('calendar_cache_unreadable'); }
    },
    write(name, value) {
      const job = queue.then(async () => {
        await mkdir(root, {recursive:true, mode:0o700});
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm',key,iv);
        const data = Buffer.concat([cipher.update(JSON.stringify(value),'utf8'),cipher.final()]);
        const dest = join(root,name), temp = dest + '.' + randomBytes(8).toString('hex');
        try {
          await writeFile(temp, Buffer.concat([iv,cipher.getAuthTag(),data]), {mode:0o600,flag:'wx'});
          await rename(temp,dest);
        } finally { await rm(temp,{force:true}); }
      });
      queue = job.catch(() => {});
      return job;
    }
  };
}

export async function createArchive({client, config, store, clock=()=>new Date(), discover=resolveCatalog}) {
  let index = await store.read('index') || {rows:{},catalog:'',cursor:'',lastSync:'',fullSync:''};
  let meta = await store.read('details-index') || {};
  let syncJob, error = '', denied = false;
  const jobs = new Map(), loaded = new Map();
  function entries() {
    if (denied) return [];
    const unique = new Map();
    for (const row of Object.values(index.rows).sort((a,b)=>b.updated.localeCompare(a.updated))) {
      const detail = meta[row.id] || {};
      const key = detail.meetingId || row.meetingId || row.id;
      if (!unique.has(key)) unique.set(key, {...row, ...detail, start:detail.start || row.start,
        summary:detail.summary || row.summary, attendees:detail.attendees?.length ? detail.attendees : row.attendees});
    }
    return [...unique.values()];
  }
  const accessError = e => ['notion_unauthorized','catalog_not_found','notion_no_sources','ambiguous_catalog'].includes(e.message);
  function refresh() {
    if (syncJob) return syncJob;
    syncJob = (async () => {
      if (!client) throw Error('notion_token_required');
      const id = await discover(client, config);
      const now = clock();
      const full = id !== index.catalog || !index.fullSync || now - Date.parse(index.fullSync) >= 86400000;
      const result = await client.queryDatabasePages(id,{maxPages:Number.MAX_SAFE_INTEGER,editedSince:full ? '' : index.cursor});
      if (!result.complete) throw Error('incomplete_sync');
      const rows = full ? {} : {...index.rows};
      let cursor = full ? '' : index.cursor;
      for (const page of result.pages) {
        const row = catalogRow(page,config.mapping);
        if (row.updated > cursor) cursor = row.updated;
        if (page.archived || page.in_trash) delete rows[row.rowId];
        else {
          const prior = index.rows[row.rowId];
          rows[row.rowId] = prior && prior.updated === row.updated && prior.id === row.id ? prior : row;
        }
      }
      const next = {catalog:id, rows, cursor,lastSync:now.toISOString(),fullSync:full ? now.toISOString() : index.fullSync};
      await store.write('index',next);
      index = next; denied = false; error = '';
      // Metadata in catalog row bodies is independent of the original note/transcript.
      // Publish the grid immediately, then checkpoint completed rows for offline restart.
      let dirty = 0;
      try {
        for (const row of Object.values(rows)) {
          if (row.enriched || row.id === row.rowId) continue;
          let fields;
          try {
            fields = parseContent(await client.listBlockChildren(row.rowId,{maxDepth:0,maxBlocks:20}));
          } catch (e) {
            if (e.message === 'notion_not_found') continue;
            throw e;
          }
          if (fields.start) row.start = fields.start;
          if (fields.meetingId) row.meetingId = fields.meetingId;
          if (fields.firefliesUrl) row.firefliesUrl = fields.firefliesUrl;
          row.enriched = true;
          if (++dirty >= 12) { await store.write('index',index); dirty = 0; }
        }
      } finally { if (dirty) await store.write('index',index); }
    })().catch(async e => {
      error = e.message;
      if (accessError(e)) {
        denied = true; loaded.clear(); index = {rows:{},catalog:'',cursor:'',lastSync:'',fullSync:''};
        await store.write('index',index);
      }
    }).finally(()=>{syncJob=null;});
    return syncJob;
  }
  async function cached(id) {
    if (!loaded.has(id)) loaded.set(id,await store.read('note-'+id));
    return loaded.get(id);
  }
  const rowFor = id => !denied && Object.values(index.rows).find(r=>r.id===id);
  async function blocksFor(id) {
    const tracker = {count:0,complete:true};
    const blocks = await client.listBlockChildren(id,{maxBlocks:100000,maxDepth:12,tracker});
    if (!tracker.complete) throw Error('incomplete_note');
    return blocks;
  }
  async function getDetail(id, {full=false}={}) {
    if (!rowFor(id)) throw Error('unknown_meeting');
    const pending = jobs.get(id);
    if (pending) { await pending; if (!full) return cached(id); }
    const job = (async () => {
      const previous = await cached(id);
      let next;
      try {
        if (!client) throw Error('notion_token_required');
        const page = await client.requestJson('/pages/'+id);
        if (page.archived || page.in_trash) throw Error('notion_not_found');
        next = previous && previous.updated === page.last_edited_time ? {...previous} : parseContent(await blocksFor(id),page);
        if (full && next.transcriptPage && next.transcriptPage !== id) {
          const linked = await client.requestJson('/pages/'+next.transcriptPage);
          if (!next.transcript || next.transcriptUpdated !== linked.last_edited_time) {
            const lines = [];
            const flatten = blocks => { for (const b of blocks) {
              const line = extractRichTextPlain(b[b.type]?.rich_text);
              if (line) lines.push(line);
              if (b.children) flatten(b.children);
            }};
            flatten(await blocksFor(next.transcriptPage));
            next.transcript = lines.join('\n'); next.transcriptUpdated = linked.last_edited_time;
          }
        }
      } catch (e) {
        if (previous && ['notion_unavailable','notion_timeout','notion_rate_limited'].includes(e.message)) return {...previous,offline:true};
        if (['notion_not_found','notion_unauthorized'].includes(e.message)) {
          loaded.delete(id); delete meta[id]; await store.write('note-'+id,null); await store.write('details-index',meta);
        }
        throw e;
      }
      if (!rowFor(id)) throw Error('unknown_meeting');
      if (JSON.stringify(previous) !== JSON.stringify(next)) {
        await store.write('note-'+id,next);
        loaded.set(id,next);
        meta[id] = {start:next.start, duration:next.duration, meetingId:next.meetingId, attendees:next.attendees,
          summary:next.summary, hasTranscript:Boolean(next.transcript || next.transcriptPage), hasSummary:Boolean(next.summary),
          hasOpenTasks:next.tasks.split('\n').some(x=>x.trim() && !x.startsWith('[x]')), indexed:true};
        await store.write('details-index',meta);
      }
      return next;
    })();
    jobs.set(id,job);
    try { return await job; } finally { if (jobs.get(id)===job) jobs.delete(id); }
  }
  async function search(q) {
    const words = q.trim().toLocaleLowerCase('pl').split(/\s+/).filter(Boolean);
    const matches = [];
    for (const row of entries()) {
      const note = row.indexed ? await cached(row.id) : null;
      const body = [row.title,row.client,row.project,row.category,...row.tags,...row.attendees,row.summary,note?.transcript,note?.decisions,note?.tasks,note?.notes].join(' ').toLocaleLowerCase('pl');
      if (words.every(w=>body.includes(w))) matches.push(row.id);
    }
    return matches;
  }
  return {refresh, getDetail, search, entries, status:()=>({lastSync:index.lastSync, syncing:Boolean(syncJob),error}),
    getPrefs:()=>store.read('preferences'),savePrefs:p=>store.write('preferences',p)};
}
