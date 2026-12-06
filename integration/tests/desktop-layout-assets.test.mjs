import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const assets = [
  ['../../apps/desktop-windows-test/brand/ff-assistant.ico.b64', 'b8a4d852bc4491248023418f459be7c3a5534cafe7992c92e63af3b035065523', [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]],
  ['../../apps/desktop-windows-test/brand/tray.ico.b64', '8a1ae75ea50b8d1b5cb94f34c05855a37991c56da6034cadd0e106ac163d3081', [16, 20, 24, 32, 48]],
  ['../calendar/web/favicon.ico.b64', '7e4ac0683af5a478660351c4eda6e363735c4be9f96735d18270179bfeb52f69', [16, 32, 48]],
];

for (const [path, sha256, sizes] of assets) {
  test(`approved multi-resolution icon bytes: ${path.split('/').at(-1)}`, async () => {
    const encoded = (await readFile(new URL(path, import.meta.url), 'utf8')).replace(/\s/g, '');
    const bytes = Buffer.from(encoded, 'base64');
    assert.equal(bytes.toString('base64'), encoded);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256);
    assert.equal(bytes.readUInt16LE(0), 0);
    assert.equal(bytes.readUInt16LE(2), 1);
    assert.equal(bytes.readUInt16LE(4), sizes.length);
    const frames = sizes.map((_, n) => {
      const index = 6 + 16 * n;
      const length = bytes.readUInt32LE(index + 8);
      const offset = bytes.readUInt32LE(index + 12);
      assert.ok(offset >= 6 + 16 * sizes.length && offset + length <= bytes.length);
      assert.equal(bytes.subarray(offset, offset + 8).toString('hex'), '89504e470d0a1a0a');
      assert.equal(bytes[index], bytes[index + 1]);
      return bytes[index] || 256;
    });
    assert.deepEqual(frames, sizes);
  });
}
