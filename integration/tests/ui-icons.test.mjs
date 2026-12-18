import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {ICONS} from '../calendar/web/icons.mjs';

// Production readiness R2-2: one icon set. The web pages use the same names and path data as
// the WPF app (Get-FfWpfIconSpec), and Coach draws SVG icons instead of emoji or Unicode glyphs.
const root = resolve(import.meta.dirname, '..', '..');
const read = (path) => readFileSync(resolve(root, path), 'utf8');

function wpfIcons() {
  const ps = read('apps/desktop-windows-test/WpfNotification.ps1');
  const start = ps.indexOf('function global:Get-FfWpfIconSpec');
  const body = ps.slice(start, ps.indexOf('default    { return $null }', start));
  return Object.fromEntries([...body.matchAll(/'([a-z]+)'\s*\{ return @\{ data = '([^']+)'; fill = \$(true|false) \} \}/g)]
    .map(([, name, d, fill]) => [name, {d, fill: fill === 'true'}]));
}

test('web icons are the WPF icons: same names, paths and fill', () => {
  const wpf = wpfIcons();
  assert.ok(Object.keys(wpf).length >= 40, 'WPF icon table not found');
  assert.deepEqual(ICONS, wpf);
});

const glyphs = /[\u2600-\u27BF\u{1F300}-\u{1FAFF}\u25A0-\u25FF\u2190-\u21FF\u2295-\u22A1]/u;

test('Coach navigation and header use SVG icons, not glyphs', () => {
  const html = read('integration/calendar/web/coach.html');
  const nav = html.slice(html.indexOf('<nav id="coachNav"'), html.indexOf('</nav>'));
  const icons = [...nav.matchAll(/<span class="nav-ico" aria-hidden="true"([^>]*)>([^<]*)<\/span>/g)];
  assert.ok(icons.length >= 11, 'navigation icons not found');
  for (const [, attrs, text] of icons) {
    const name = /data-icon="([a-z]+)"/.exec(attrs)?.[1];
    if (name) {
      assert.ok(ICONS[name], `unknown icon ${name}`);
      assert.equal(text, '', `icon ${name} also has text`);
    } else {
      assert.match(text, /^[A-Z]{2}$/, `navigation icon "${text}" is neither an SVG icon nor a language code`);
    }
  }
  const header = html.slice(html.indexOf('<header'), html.indexOf('</header>'));
  assert.doesNotMatch(header.replace(/<title>.*?<\/title>/s, ''), glyphs, 'header still has glyph icons');
});

test('Coach buttons draw glyph labels as icons and the theme toggle has no emoji', () => {
  const js = read('integration/calendar/web/coach.mjs');
  assert.doesNotMatch(js, /[\u2600\u{1F319}]/u, 'sun/moon emoji still in coach.mjs');
  // Every label that starts with a glyph goes through el()/setLabel, never straight into textContent.
  const direct = js.split('\n').filter((line) => /textContent\s*=\s*[^;]*['`](❚❚|[▶⏸■●✕✓⚠])\s/u.test(line));
  assert.deepEqual(direct, []);
  const map = /const GLYPH_ICONS = \{([^}]+)\}/.exec(js)?.[1] || '';
  for (const name of [...map.matchAll(/'([a-z]+)'/g)].map((m) => m[1])) {
    assert.ok(ICONS[name], `GLYPH_ICONS points to unknown icon ${name}`);
  }
});

test('the calendar server serves the icon module', () => {
  const server = read('integration/calendar/server.mjs');
  assert.match(server, /\['\/icons\.mjs',\['icons\.mjs','text\/javascript'\]\]/);
});
