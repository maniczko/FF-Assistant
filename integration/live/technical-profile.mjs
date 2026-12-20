/** FF-197. The worker enforces this policy independently of Windows UI state. */
export function acceptsTechnicalCommand(line) {
  if (typeof line !== 'string' || /[\r\n\0]/.test(line)) return false;
  const parts = line.trim().split(/\s+/);
  const [verb,first,second,third] = parts;
  if (['stop','cancel','memory-reset','memory-status','reload-commands'].includes(verb)) return parts.length === 1;
  if (verb === 'decide' || verb === 'boundary') return /^[a-f0-9-]{36}$/.test(first ?? '');
  if (verb === 'compare-preview') return parts.length === 3 && /^[a-f0-9]{32}$/.test(first ?? '') && /^[a-f0-9-]{36}$/.test(second ?? '');
  if (verb === 'hint') return parts.length === 3 && /^[a-f0-9]{32}$/.test(second);
  return verb === 'adhoc' && /^[a-f0-9]{32}$/.test(first) && second === 'preview' && third !== '+notion';
}
