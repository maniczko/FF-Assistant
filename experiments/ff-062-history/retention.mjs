// Pure retention decisions. This module never reads, writes or deletes history.
export function expiredHistoryIds(records, { enabled = false, retentionDays, now = Date.now() } = {}) {
  if (!Array.isArray(records) || typeof enabled !== 'boolean') throw new TypeError('Invalid policy');
  if (!enabled) return [];
  if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650 || !Number.isSafeInteger(now)) throw new TypeError('Invalid retention settings');
  const cutoff = now - retentionDays * 86400000;
  const seen = new Set();
  return records.map(record => {
    if (!record || typeof record.id !== 'string' || !record.id.trim() || seen.has(record.id) || !Number.isSafeInteger(record.createdAt) || record.createdAt < 0 || record.createdAt > now) throw new TypeError('Invalid history metadata');
    seen.add(record.id);
    return record.createdAt <= cutoff ? record.id : null;
  }).filter(id => id !== null);
}
