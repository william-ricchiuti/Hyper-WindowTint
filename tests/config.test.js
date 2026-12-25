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
