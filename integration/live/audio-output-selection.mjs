/** Local output selection. No recording, playback, logging or implicit fallback. */
const validId = id => typeof id === 'string' && id.length > 0 && id.length <= 1024 && !/[\x00-\x1f\x7f]/.test(id);

/** Convert the read-only Windows probe output to the host's internal format. */
export function normalizeWindowsAudioOutputs(outputs) {
  if (!Array.isArray(outputs) || outputs.length > 512) throw TypeError('invalid_audio_outputs');
  const seen = new Set();
  return Object.freeze(outputs.map(item => {
    if (!item || !validId(item.Id) || seen.has(item.Id) || typeof item.Name !== 'string' ||
        item.Name.length > 512 || /[\x00-\x1f\x7f]/.test(item.Name) || typeof item.IsDefault !== 'boolean') {
      throw TypeError('invalid_audio_outputs');
    }
    seen.add(item.Id);
    return Object.freeze({ id:item.Id, name:item.Name, isDefault:item.IsDefault });
  }));
}

export function resolveAudioOutput(outputs, selectedId) {
  if (!validId(selectedId)) return Object.freeze({ ok:false, code:'output_not_selected' });
  if (!Array.isArray(outputs)) return Object.freeze({ ok:false, code:'outputs_unavailable' });
  const found = outputs.filter(o => o && typeof o === 'object' && o.id === selectedId);
  if (found.length === 0) return Object.freeze({ ok:false, code:'output_disconnected' });
  if (found.length !== 1 || typeof found[0].name !== 'string' || !found[0].name.trim()) {
    return Object.freeze({ ok:false, code:'output_ambiguous' });
  }
  return Object.freeze({ ok:true, output:Object.freeze({ id:selectedId, name:found[0].name }) });
}

/** Injected storage and discovery are supplied by the host; selection is always explicit. */
export function createAudioOutputSelector({ list, read, write } = {}) {
  if (typeof list !== 'function' || typeof read !== 'function' || typeof write !== 'function') throw TypeError('output_dependencies_required');
  async function resolve() {
    try { return resolveAudioOutput(await list(), await read()); }
    catch { return Object.freeze({ ok:false, code:'outputs_unavailable' }); }
  }
  async function select(id) {
    try {
      const selected = resolveAudioOutput(await list(), id);
      if (!selected.ok) return selected;
      await write(id);
      return selected;
    } catch { return Object.freeze({ ok:false, code:'outputs_unavailable' }); }
  }
  return Object.freeze({ resolve, select });
}
