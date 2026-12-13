/** Select a recent, bounded context without logging or persisting its contents. */
export function selectTranscriptContext(input, maxChars = 3000) {
  if (typeof input !== 'string' || !Number.isInteger(maxChars) || maxChars < 1) return '';
  const text = input.trim();
  if (text.length <= maxChars) return text;
  let tail = text.slice(-maxChars);
  if (/^[\uDC00-\uDFFF]/.test(tail)) tail = tail.slice(1);
  // Prefer a sentence boundary. If there is none, keep the most recent text:
  // a long current utterance is more useful than an empty context.
  const boundary = /[.!?…](?:["'”’)]*)\s+/u.exec(tail);
  if (boundary && boundary.index < tail.length * 0.5) {
    const complete = tail.slice(boundary.index + boundary[0].length).trimStart();
    if (complete) tail = complete;
  }
  return tail;
}
