'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { Hyper, Machine } = require('./hyper');

const RGB = [
  { name: 'red', hex: '#ef4444' },
  { name: 'green', hex: '#22c55e' },
  { name: 'blue', hex: '#3b82f6' },
];

function setUp(windowTint, count = 12) {
  const machine = new Machine();
  const roots = Array.from({ length: count }, (_, i) => `/Users/will/code/p${i}`);
  machine.gitInit(...roots);
  const hyper = new Hyper({ machine, windowTint });
  return { hyper, roots, window: hyper.window() };
}

async function colorsOf(window, folders) {
  const colors = [];
  for (const folder of folders) {
    await window.tab(folder);
    colors.push(window.color);
  }
  return colors;
}

test('a custom palette is used, and its colors do not repeat early', async () => {
  const { window, roots } = setUp({ palette: RGB });
  const colors = await colorsOf(window, roots.slice(0, 3));
  assert.deepEqual([...colors].sort(), RGB.map((c) => c.hex).sort());
});

test('a palette longer than 12 gives every project its own color', async () => {
  const palette = Array.from({ length: 20 }, (_, i) => (
    { name: `c${i}`, hex: `#${(0x300000 + i * 0x0a1b2c).toString(16).padStart(6, '0')}` }));
  const { window, roots } = setUp({ palette }, 20);
  assert.equal(new Set(await colorsOf(window, roots)).size, 20);
});

test('a palette of one color works', async () => {
  const { window, roots } = setUp({ palette: [RGB[0]] });
  assert.deepEqual(await colorsOf(window, roots.slice(0, 3)), ['#ef4444', '#ef4444', '#ef4444']);
});

test('glow: false turns the glow off and leaves the border', () => {
  const { css } = setUp({ glow: false }).hyper;
  assert.doesNotMatch(css, /--tint-glow/);
  assert.match(css, /inset 0 0 0 3px var\(--tint-color, transparent\)/);
});

test('saving the config recolors open tabs without a restart', async () => {
  const { hyper, window, roots } = setUp(undefined);
  const first = await window.tab(roots[0]);
  await window.tab(roots[1]);
  await hyper.saveConfig({ palette: RGB, glow: false, borderWidth: '5px', showBadge: true });
  const second = window.color;
  assert.ok(RGB.some((c) => c.hex === second), `${second} is in the new palette`);
  const firstColor = await window.focus(first);
  assert.ok(RGB.some((c) => c.hex === firstColor));
  assert.notEqual(firstColor, second);
  assert.match(hyper.css, /0 0 0 5px/);
  assert.match(hyper.css, /::after/);

  // The same config from a fresh start gives the same colors.
  const fresh = setUp({ palette: RGB });
  assert.deepEqual(await colorsOf(fresh.window, roots.slice(0, 2)), [firstColor, second]);
});

test('saving the config without touching the palette sends nothing', async () => {
  const { hyper, window, roots } = setUp({ palette: RGB });
  await window.tab(roots[0]);
  window.sent.length = 0;
  await hyper.saveConfig({ palette: RGB, borderWidth: '1px' });
  assert.deepEqual(window.sent, []);
});

test('nonsense in windowTint falls back to the defaults', () => {
  const normal = new Hyper().css;
  for (const windowTint of [null, true, 'red', 7, [], {}, { palette: 'red' }, { palette: [] },
    { palette: [null, 3, {}, { name: '', hex: '#ffffff' }, { name: 'x', hex: 'red' }] }]) {
    assert.equal(new Hyper({ windowTint }).css, normal, JSON.stringify(windowTint));
  }
});

test('a palette name with quotes stays one CSS string', async () => {
  const { window, roots } = setUp({ palette: [{ name: 'my "best" \\ red', hex: '#ef4444' }] });
  await window.tab(roots[0]);
  assert.equal(window.name, '"my \\"best\\" \\\\ red"');
});

test('borderWidth takes a number or a CSS length', () => {
  const width = (borderWidth) => /inset 0 0 0 (.*) var\(--tint-color/.exec(
    new Hyper({ windowTint: { borderWidth } }).css)[1];
  assert.equal(width(5), '5px');
  assert.equal(width(0), '0px');
  assert.equal(width('0'), '0px');
  assert.equal(width('3'), '3px');
  assert.equal(width(1.5), '1.5px');
  assert.equal(width(' 2px '), '2px');
  assert.equal(width('.2em'), '.2em');
  assert.equal(width('calc(1px + 0.1em)'), 'calc(1px + 0.1em)');
  for (const bad of ['', 'thick', '-1px', -1, NaN, Infinity, null, true, '3 px',
    '3px red, inset 0 0 0 9px', '3px; color: red', 'calc(1px)} body {color: red', 'var(--x;)']) {
    assert.equal(width(bad), '3px', String(bad));
  }
});

test('three-digit colors work, eight-digit colors keep their alpha on the border only', async () => {
  const short = setUp({ palette: [{ name: 'red', hex: '#f0a' }] });
  await short.window.tab(short.roots[0]);
  assert.equal(short.window.vars['--tint-color'], '#ff00aa');
  assert.equal(short.window.vars['--tint-tab-bg'], '#ff00aa22');

  const long = setUp({ palette: [{ name: 'red', hex: '#ff00aacc' }] });
  await long.window.tab(long.roots[0]);
  assert.equal(long.window.vars['--tint-color'], '#ff00aacc');
  assert.equal(long.window.vars['--tint-tab-bg'], '#ff00aa22');
});

test('palette colors work without a # and without a name', async () => {
  const { hyper, window, roots } = setUp({ palette: [{ hex: 'f0a' }] });
  await window.tab(roots[0]);
  assert.equal(window.color, '#ff00aa');
  assert.equal(window.name, '"#ff00aa"');
  assert.deepEqual(hyper.warnings, []);
});

test('unusable palette entries are skipped with one warning', async () => {
  const palette = [RGB[0], { name: 'x', hex: 'red' }, null, 'blue', { name: 'y', hex: ['#f00'] }];
  const { hyper, window, roots } = setUp({ palette });
  hyper.decoratedConfig();
  await hyper.saveConfig({ palette, borderWidth: 1 });
  assert.equal(hyper.warnings.length, 1);
  assert.match(hyper.warnings[0], /^hyper-windowtint: .* 2, 3, 4, 5$/);
  assert.deepEqual(await colorsOf(window, roots.slice(0, 2)), ['#ef4444', '#ef4444']);
});

// The greens have the same hue, so after red they are equally far away.
// Recorded from the code of 0.3.10 with these colors as its palette.
test('ties between equally distant colors are settled as in 0.3.10', async () => {
  const palette = ['ff0000', '00ff00', '00cc00', '009900', '006600', '003300']
    .map((hex) => ({ name: hex, hex }));
  const recorded = { a: 'ff0000 00cc00 009900', b: '00ff00 ff0000 006600',
    c: '00cc00 ff0000 003300', d: '00ff00 ff0000 00cc00' };
  for (const letter of Object.keys(recorded)) {
    const machine = new Machine();
    const folders = [0, 1, 2].map((i) => `/Users/will/code/${letter}${i}`);
    machine.gitInit(...folders);
    const window = new Hyper({ machine, windowTint: { palette } }).window();
    const names = [];
    for (const folder of folders) {
      await window.tab(folder);
      names.push(JSON.parse(window.name));
    }
    assert.equal(names.join(' '), recorded[letter]);
  }
});

test('new projects get a color after changing to a smaller palette', async () => {
  const { hyper, window, roots } = setUp(undefined, 30);
  const uid = await window.tab(roots[0]);
  for (let i = 1; i < 12; i++) await window.cd(uid, roots[i]);
  await hyper.saveConfig({ palette: RGB });
  for (let i = 12; i < 30; i++) {
    const before = window.color;
    assert.notEqual(await window.cd(uid, roots[i]), before);
    assert.ok(RGB.some((c) => c.hex === window.color));
  }
});

test('a new palette is handed out in the order the projects were first opened', async () => {
  const { hyper, window, roots } = setUp(undefined);
  const first = await window.tab(roots[0]);
  const second = await window.tab(roots[1]);
  await window.cd(first, roots[2]); // the first tab now has the newest project
  await hyper.saveConfig({ palette: RGB });
  const fresh = setUp({ palette: RGB });
  const expected = await colorsOf(fresh.window, roots.slice(0, 3));
  assert.equal(await window.focus(first), expected[2]);
  assert.equal(await window.focus(second), expected[1]);
});

test('no CSS for tab bar parts that have no top border to color', () => {
  assert.doesNotMatch(new Hyper().css, /tabs_title|tabs_borderShim|border-top-color/);
});
