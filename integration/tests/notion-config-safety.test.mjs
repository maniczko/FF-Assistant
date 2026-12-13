import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {loadNotionSourcesConfigFromFile, normalizeNotionSourcesConfig} from '../notion/notion-config.mjs';
import {createNotionService} from '../notion/notion-service.mjs';

test('invalid or absent Notion config never widens access to workspace', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ff-notion-config-'));
  try {
    const path = join(dir, 'notion.json');
    const cases = [null, '', '{invalid', 'null', '[]', 'x'.repeat(131073), '{"accessScope":"typo"}'];
    for (const contents of cases) {
      if (contents !== null) writeFileSync(path, contents);
      const config = loadNotionSourcesConfigFromFile(path);
      assert.equal(config.accessScope, 'allowlist');
      let calls = 0;
      const service = createNotionService({token:'test-token', configPath:path, fetchImpl:async () => { calls++; throw Error('unexpected network'); }});
      const result = await service.sync();
      assert.equal(result.ok, false);
      assert.equal(result.code, 'notion_no_sources');
      assert.equal(calls, 0);
    }
    assert.equal(loadNotionSourcesConfigFromFile('').accessScope, 'allowlist');
    assert.equal(normalizeNotionSourcesConfig({accessScope:'workspace'}).accessScope, 'workspace');
    writeFileSync(path, JSON.stringify({accessScope:'workspace'}));
    assert.equal(loadNotionSourcesConfigFromFile(path).accessScope, 'workspace');
  } finally {
    rmSync(dir, {recursive:true, force:true});
  }
});
