/** Apply a conservative time boundary to timestamped realtime chunks.
 * Chunks crossing the boundary cannot be safely split by time and are omitted.
 * Desktop captures have no per-chunk timestamps and keep their separate
 * character-bounded behaviour; they must not be presented as time-bounded.
 */
export function boundLiveContext(snapshot, windowSeconds) {
  if (!snapshot || !Array.isArray(snapshot.chunks)) return snapshot;
  const chunks = snapshot.chunks;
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
