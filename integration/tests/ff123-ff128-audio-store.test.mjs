import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFileAudioOutputStorage, normalizeAudioConfig } from '../live/audio-output-store.mjs';
import { createAudioOutputSelector } from '../live/audio-output-selection.mjs';

test('FF-123/FF-128: file storage persists selected headphones across restarts without persisting automatic opt-in', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-audio-store-'));
  try {
    const filePath = path.join(tmpDir, 'audio-output.json');
    const storage1 = createFileAudioOutputStorage({ filePath });
    let devices = [
      { id: 'spk-1', name: 'Głośniki Realtek', isDefault: true },
      { id: 'hp-1', name: 'Jabra Evolve2 Headphones', isDefault: false }
    ];
    const selector1 = createAudioOutputSelector({
      list: async () => devices,
      read: storage1.read,
      write: async id => storage1.write(id, { selectedName: 'Jabra Evolve2 Headphones', volume: 0.7, duckingOptIn: true })
    });
    assert.equal((await selector1.resolve()).code, 'output_not_selected');
    assert.equal((await selector1.select('hp-1')).ok, true);

    // Simulate malicious/legacy config with automaticOptIn: true on disk -> must normalize to false
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    raw.automaticOptIn = true;
    fs.writeFileSync(filePath, JSON.stringify(raw), 'utf8');

    const storage2 = createFileAudioOutputStorage({ filePath });
    const cfg = storage2.readConfig();
    assert.equal(cfg.selectedId, 'hp-1');
    assert.equal(cfg.volume, 0.7);
    assert.equal(cfg.duckingOptIn, true);
    assert.equal(cfg.automaticOptIn, false);

    // Restart selector: resolves persisted headphones, then unplug -> fail-closed without speaker fallback
    const selector2 = createAudioOutputSelector({ list: async () => devices, read: storage2.read, write: storage2.write });
    assert.equal((await selector2.resolve()).output.id, 'hp-1');
    devices = [{ id: 'spk-1', name: 'Głośniki Realtek', isDefault: true }];
    assert.equal((await selector2.resolve()).code, 'output_disconnected');
    assert.equal(normalizeAudioConfig({ volume: 99, duckFactor: 0.01 }).volume, 1);
    assert.equal(normalizeAudioConfig({ volume: 99, duckFactor: 0.01 }).duckFactor, 0.25);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
