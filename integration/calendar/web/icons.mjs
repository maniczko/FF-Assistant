// FF Assistant icon set for the web pages (Coach, Calendar). Same names and path data as
// Get-FfWpfIconSpec in apps/desktop-windows-test/WpfNotification.ps1 (15 x 15 grid, stroke 1.65,
// round caps); integration/tests/ui-icons.test.mjs keeps the two in sync.
export const ICONS = {
  sparkles: {d: 'M7.5 1L9 5L13 6.5L9 8L7.5 12L6 8L2 6.5L6 5Z M12.5 9.5L13.1 11.1L14.7 11.7L13.1 12.3L12.5 13.9L11.9 12.3L10.3 11.7L11.9 11.1Z', fill: true},
  play: {d: 'M4 2.5L12.5 7.5L4 12.5Z', fill: true},
  stop: {d: 'M3.5 3.5H11.5V11.5H3.5Z', fill: true},
  calendar: {d: 'M2.5 4.5H12.5V13H2.5Z M2.5 7H12.5 M5 2.5V5.5 M10 2.5V5.5', fill: false},
  sliders: {d: 'M2 4H6 M9 4H13 M7.5 2.5V5.5 M2 8H8 M11 8H13 M9.5 6.5V9.5 M2 12H4 M7 12H13 M5.5 10.5V13.5', fill: false},
  gear: {d: 'M7.5 5.6A1.9 1.9 0 1 1 7.5 9.4A1.9 1.9 0 1 1 7.5 5.6Z M7.5 3.4A4.1 4.1 0 1 1 7.5 11.6A4.1 4.1 0 1 1 7.5 3.4Z M7.5 1.4V3.4 M7.5 11.6V13.6 M1.4 7.5H3.4 M11.6 7.5H13.6 M3.2 3.2L4.6 4.6 M10.4 10.4L11.8 11.8 M3.2 11.8L4.6 10.4 M10.4 4.6L11.8 3.2', fill: false},
  key: {d: 'M5 10.5A3 3 0 1 1 5 4.5A3 3 0 0 1 7.8 6.5H13.5V9H11.5V7.5H9.5V9H7.8A3 3 0 0 1 5 10.5Z', fill: false},
  wave: {d: 'M2 8V6 M5 11.5V2.5 M8 9.5V4.5 M11 12.5V1.5 M13.5 8.5V5.5', fill: false},
  book: {d: 'M7.5 4.2C6.1 3.2 4.1 2.8 2 3.2V12C4.1 11.6 6.1 12 7.5 13C8.9 12 10.9 11.6 13 12V3.2C10.9 2.8 8.9 3.2 7.5 4.2Z M7.5 4.2V13', fill: false},
  tray: {d: 'M2.5 9.5V12C2.5 12.6 3 13 3.5 13H11.5C12 13 12.5 12.6 12.5 12V9.5 M7.5 2V9.5 M4.8 6.8L7.5 9.6L10.2 6.8', fill: false},
  chat: {d: 'M2.5 3.5H12.5C13.1 3.5 13.5 3.9 13.5 4.5V10C13.5 10.6 13.1 11 12.5 11H6L3 13.5V11H2.5C1.9 11 1.5 10.6 1.5 10V4.5C1.5 3.9 1.9 3.5 2.5 3.5Z M5 7.2H10', fill: false},
  send: {d: 'M13.5 2L6.8 8.7 M13.5 2L9.2 13.5L6.8 8.7L2 6.3Z', fill: false},
  refresh: {d: 'M12.5 6.5A5 5 0 1 0 11.4 10.8 M12.8 2.8V6.6H9', fill: false},
  copy: {d: 'M5 5H11.5C12.1 5 12.5 5.4 12.5 6V12.5C12.5 13.1 12.1 13.5 11.5 13.5H5C4.4 13.5 4 13.1 4 12.5V6C4 5.4 4.4 5 5 5Z M2.5 9.5H2C1.4 9.5 1 9.1 1 8.5V2.5C1 1.9 1.4 1.5 2 1.5H8.5C9.1 1.5 9.5 1.9 9.5 2.5V3', fill: false},
  expand: {d: 'M9 2.5H12.5V6 M6 12.5H2.5V9 M12.5 2.5L8.2 6.8 M2.5 12.5L6.8 8.2', fill: false},
  pin: {d: 'M9.5 2L13 5.5L11.5 7L11 9.5L8.5 12L6.5 10L3 13.5 M6 7.5L8.5 5L8 2.8L9.5 2 M5.5 7L3 9.5L6 10', fill: false},
  close: {d: 'M3.5 3.5L11.5 11.5 M11.5 3.5L3.5 11.5', fill: false},
  search: {d: 'M6.8 11.5A4.7 4.7 0 1 1 6.8 2.1A4.7 4.7 0 1 1 6.8 11.5Z M10.3 10.3L13.5 13.5', fill: false},
  check: {d: 'M2.5 8L6 11.5L12.8 4', fill: false},
  plus: {d: 'M7.5 2.5V12.5 M2.5 7.5H12.5', fill: false},
  trash: {d: 'M3 4H12 M5.5 4V2.5H9.5V4 M4.2 4L4.8 12.5H10.2L10.8 4', fill: false},
  undo: {d: 'M4.5 5.5H9.5A3.2 3.2 0 1 1 9.5 12H5 M4.5 5.5L7 3 M4.5 5.5L7 8', fill: false},
  folder: {d: 'M2 4C2 3.4 2.4 3 3 3H6.2L7.6 4.5H12.5C13.1 4.5 13.5 4.9 13.5 5.5V11.5C13.5 12.1 13.1 12.5 12.5 12.5H3C2.4 12.5 2 12.1 2 11.5Z', fill: false},
  shield: {d: 'M7.5 1.8L12.5 3.8V7.6C12.5 10.6 10.3 12.5 7.5 13.5C4.7 12.5 2.5 10.6 2.5 7.6V3.8Z', fill: false},
  link: {d: 'M6 9L9 6 M4.5 7.5L3.3 8.7A2.1 2.1 0 1 0 6.3 11.7L7.5 10.5 M7.5 4.5L8.7 3.3A2.1 2.1 0 1 1 11.7 6.3L10.5 7.5', fill: false},
  external: {d: 'M8.5 2.5H12.5V6.5 M12.5 2.5L6.5 8.5 M10.5 8.8V11.5C10.5 12.1 10.1 12.5 9.5 12.5H3.5C2.9 12.5 2.5 12.1 2.5 11.5V5.5C2.5 4.9 2.9 4.5 3.5 4.5H6.2', fill: false},
  prev: {d: 'M9.5 3L4.5 7.5L9.5 12', fill: false},
  next: {d: 'M5.5 3L10.5 7.5L5.5 12', fill: false},
  grid: {d: 'M2.5 2.5H6.5V6.5H2.5Z M8.5 2.5H12.5V6.5H8.5Z M2.5 8.5H6.5V12.5H2.5Z M8.5 8.5H12.5V12.5H8.5Z', fill: false},
  target: {d: 'M7.5 2A5.5 5.5 0 1 1 7.5 13A5.5 5.5 0 1 1 7.5 2Z M7.5 5.3A2.2 2.2 0 1 1 7.5 9.7A2.2 2.2 0 1 1 7.5 5.3Z', fill: false},
  mic: {d: 'M7.5 1.8C8.6 1.8 9.3 2.6 9.3 3.6V7.4C9.3 8.4 8.6 9.2 7.5 9.2C6.4 9.2 5.7 8.4 5.7 7.4V3.6C5.7 2.6 6.4 1.8 7.5 1.8Z M3.5 7A4 4 0 0 0 11.5 7 M7.5 11V13.3', fill: false},
  bolt: {d: 'M8.5 1.5L3.5 8.5H7.5L6.5 13.5L11.5 6.5H7.5Z', fill: false},
  trend: {d: 'M2 11L6 7L8.5 9.5L13 5 M9.8 5H13V8.2', fill: false},
  headphones: {d: 'M2.5 10V8A5 5 0 0 1 12.5 8V10 M2.5 10H4.5V13H3.5C2.9 13 2.5 12.6 2.5 12Z M12.5 10H10.5V13H11.5C12.1 13 12.5 12.6 12.5 12Z', fill: false},
  clock: {d: 'M7.5 2A5.5 5.5 0 1 1 7.5 13A5.5 5.5 0 1 1 7.5 2Z M7.5 4.5V7.5L9.5 9', fill: false},
  sun: {d: 'M7.5 5.2A2.3 2.3 0 1 1 7.5 9.8A2.3 2.3 0 1 1 7.5 5.2Z M7.5 1.5V3 M7.5 12V13.5 M1.5 7.5H3 M12 7.5H13.5 M3.3 3.3L4.3 4.3 M10.7 10.7L11.7 11.7 M3.3 11.7L4.3 10.7 M10.7 4.3L11.7 3.3', fill: false},
  moon: {d: 'M12.5 9.2A5.3 5.3 0 1 1 5.8 2.5A4.2 4.2 0 0 0 12.5 9.2Z', fill: false},
  pause: {d: 'M4 3H6.5V12H4Z M8.5 3H11V12H8.5Z', fill: true},
  record: {d: 'M7.5 3.5A4 4 0 1 1 7.5 11.5A4 4 0 1 1 7.5 3.5Z', fill: true},
  warning: {d: 'M7.5 2L13.5 12.5H1.5Z M7.5 6V9 M7.5 10.8V11', fill: false},
  globe: {d: 'M7.5 1.8A5.7 5.7 0 1 1 7.5 13.2A5.7 5.7 0 1 1 7.5 1.8Z M1.8 7.5H13.2 M7.5 1.8C9.3 3.4 9.3 11.6 7.5 13.2 M7.5 1.8C5.7 3.4 5.7 11.6 7.5 13.2', fill: false},
};

const SVG = 'http://www.w3.org/2000/svg';

export function icon(name, size = 14) {
  const spec = ICONS[name];
  if (!spec) throw new Error('Unknown icon: ' + name);
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 15 15');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('class', 'ff-icon');
  svg.dataset.icon = name;
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', spec.d);
  if (spec.fill) {
    path.setAttribute('fill', 'currentColor');
  } else {
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.65');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
  }
  svg.append(path);
  return svg;
}

// Puts an icon before the text of a button or label, replacing what it showed.
export function setIconLabel(node, name, text) {
  node.replaceChildren(icon(name), document.createTextNode(text));
  node.classList.add('has-icon');
  return node;
}
