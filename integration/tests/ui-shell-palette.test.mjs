import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';

// Production readiness R0-4: one visual system. The embedded modules (Commands, Knowledge,
// Productivity) and the dialogs follow the light main window; only the hint card stays a dark
// overlay. These colours are the shell palette (WpfNotification.ps1 main surface).
const shellPalette = new Set([
  '#F7F7FA', '#FFFFFF', '#F4F1FF', '#EFE9FF', '#EFEFF4', // surfaces, tint, pressed
  '#E4E4EC', '#D2D2DD', '#CFC3F7', '#B4B1CA',            // lines, accent line, scroll thumb
  '#6A3DE8', '#5830C7', '#47289E',                       // accent, accent text, focus
  '#14141C', '#3C3C4C', '#55556A', '#6B6B80',            // text
  '#B4232A', '#FDEEEE', '#F4C4C4',                       // danger
  '#8A5000', '#FFF7E6', '#F2D19B',                       // warning
  '#15803D', '#EEF8F1', '#B7E0C4',                       // success
  '#0F766E', '#ECF8F6', '#A7DCD5',                       // info (teal)
  '#1D4ED8', '#EFF5FF', '#BFD3F7',                       // info (blue)
]);

const root = resolve(import.meta.dirname, '..', '..');
const read = (path) => readFileSync(resolve(root, path), 'latin1');
const colours = (text) => [...new Set((text.match(/#[0-9A-Fa-f]{6}(?![0-9A-Fa-f])/g) || []).map((c) => c.toUpperCase()))];
const functionBody = (text, name) => {
  const start = text.indexOf(`function global:${name} {`);
  assert.ok(start >= 0, `${name} missing`);
  const end = text.indexOf("'@", text.indexOf("@'", start));
  return text.slice(start, end);
};

const modules = ['apps/desktop-windows-test/Edytor-polecen.ps1', 'scripts/NotionKnowledgeWindow.ps1', 'scripts/WpfDialogs.ps1'];

for (const path of modules) {
  test(`${path} uses only the shell palette`, () => {
    const text = read(path);
    const foreign = colours(text).filter((c) => !shellPalette.has(c));
    assert.deepEqual(foreign, [], `${path} has colours outside the shell palette`);
    assert.doesNotMatch(text, /Get-FfWpfDarkControlStylesXaml/, `${path} still loads the dark control styles`);
    const windows = (text.match(/Set-FfWpfWindowDarkChrome -Window \$win\b(?! -Light)/g) || []).length;
    assert.equal(windows, 0, `${path} gives a window the dark title bar`);
  });
}

test('shared light control styles use only the shell palette; the card keeps the dark set', () => {
  const shell = read('apps/desktop-windows-test/WpfNotification.ps1');
  const light = functionBody(shell, 'Get-FfWpfLightControlStylesXaml');
  assert.deepEqual(colours(light).filter((c) => !shellPalette.has(c)), []);
  const dark = functionBody(shell, 'Get-FfWpfDarkControlStylesXaml');
  assert.ok(colours(dark).some((c) => !shellPalette.has(c)), 'the hint card overlay must stay dark');
});
