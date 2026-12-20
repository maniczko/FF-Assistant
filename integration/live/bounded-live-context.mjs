/** Apply a conservative time boundary (or explicit chunk IDs) to timestamped realtime chunks.
 * Chunks crossing the boundary cannot be safely split by time and are omitted.
 * Desktop captures have no per-chunk timestamps and keep their separate
 * character-bounded behaviour; they must not be presented as time-bounded.
 */
export function boundLiveContext(snapshot, windowSeconds, selectedChunkIds = null) {
  if (!snapshot || !Array.isArray(snapshot.chunks)) return snapshot;
  const chunks = snapshot.chunks;
  if (selectedChunkIds !== null && selectedChunkIds !== undefined) {
    if (!Array.isArray(selectedChunkIds) || selectedChunkIds.length === 0) {
      return { ...snapshot, chunks: [], text: '', invalidChunkSelection: true, truncatedByChunkSelection: true };
    }
    const rawIds = selectedChunkIds.map(id => (typeof id === 'string' ? id.trim() : ''));
    if (rawIds.some(id => !id)) {
      return { ...snapshot, chunks: [], text: '', invalidChunkSelection: true, truncatedByChunkSelection: true };
    }
    const wanted = new Set(rawIds);
    const selected = chunks.filter(c => c && typeof c.chunkId === 'string' && wanted.has(c.chunkId));
    const matchedIds = new Set(selected.map(c => c.chunkId));
    const allMatched = matchedIds.size === wanted.size;
    const allHaveText = selected.length > 0 && selected.every(c => typeof c.text === 'string' && c.text.trim().length > 0);
    if (!allMatched || !allHaveText) {
      return {
        ...snapshot,
        chunks: [],
        text: '',
        invalidChunkSelection: true,
        truncatedByChunkSelection: true
      };
    }
    return {
      ...snapshot,
      chunks: selected,
      text: selected.map(c => `${c.speakerLabel || 'Mówca'}: ${c.text}`).join('\n'),
      truncatedByChunkSelection: selected.length !== chunks.length
    };
  }
  const timestamped = chunks.some(c => c.startSeconds !== undefined || c.endSeconds !== undefined);
  if (!timestamped) return snapshot;
  if (!Number.isFinite(windowSeconds) || windowSeconds <= 0 ||
      !Number.isFinite(snapshot.latestEndSeconds) || snapshot.latestEndSeconds < 0 ||
      chunks.some(c => !Number.isFinite(c.startSeconds) || !Number.isFinite(c.endSeconds) ||
        c.startSeconds < 0 || c.endSeconds < c.startSeconds || c.endSeconds > snapshot.latestEndSeconds)) {
    return { ...snapshot, chunks: [], text: '', truncatedByTimeBoundary: true };
  }
  const cutoff = Math.max(0, snapshot.latestEndSeconds - windowSeconds);
  const selected = chunks.filter(c => c.startSeconds >= cutoff);
  return { ...snapshot, chunks: selected,
    text: selected.map(c => `${c.speakerLabel || 'Mówca'}: ${c.text}`).join('\n'),
    truncatedByTimeBoundary: selected.length !== chunks.length };
}
