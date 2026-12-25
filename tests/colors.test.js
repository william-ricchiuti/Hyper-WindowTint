'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { Hyper, Machine } = require('./hyper');

/** A machine with `count` git projects: /Users/will/code/p0, p1, ... */
function projects(count, options) {
  const machine = new Machine(options);
  const roots = [];
  for (let i = 0; i < count; i++) roots.push(`/Users/will/code/p${i}`);
  machine.gitInit(...roots);
  return { machine, roots };
}

/** Open one tab per folder and list the color names, in order. */
async function openAll(window, folders) {
  const names = [];
  for (const folder of folders) {
    await window.tab(folder);
    names.push(JSON.parse(window.name));
  }
  return names;
}

// Recorded from 0.3.10. If this fails, people's windows change color when
// they update, so do not edit the lists to make it pass.
test('the default palette gives the same colors as 0.3.10', async () => {
  const { machine, roots } = projects(16);
  const names = await openAll(new Hyper({ machine }).window(), roots);
  assert.deepEqual(names, ('violet lime rose teal amber fuchsia sky pink '
    + 'indigo orange emerald cyan cyan teal emerald lime').split(' '));

  const real = ['website', 'api', 'mobile-app', 'dotfiles', 'notes', 'infra', 'blog', 'shop',
    'backend', 'frontend', 'docs', 'landing', 'golf'].map((name) => `/Users/will/${name}`);
  const other = new Machine();
  other.gitInit(...real);
  const otherNames = await openAll(new Hyper({ machine: other }).window(), real);
  assert.deepEqual(otherNames, 'emerald pink indigo lime orange fuchsia sky rose violet amber teal cyan violet'.split(' '));
});

test('the first 12 projects get 12 different colors', async () => {
  const { machine, roots } = projects(12);
  const names = await openAll(new Hyper({ machine }).window(), roots);
  assert.equal(new Set(names).size, 12);
});

test('tabs and windows in the same project share a color', async () => {
  const { machine, roots } = projects(2);
  machine.mkdir(`${roots[0]}/src`);
  const hyper = new Hyper({ machine });
  const [one, two] = [hyper.window(), hyper.window()];
  const first = await one.tab(roots[0]);
  const color = one.color;
  await one.tab(roots[1]);
  assert.notEqual(one.color, color);
  await two.tab(`${roots[0]}/src`);
  assert.equal(two.color, color);
  assert.equal(await one.focus(first), color);
});

test('a session without a folder still gets a color', async () => {
  const window = new Hyper().window();
  await window.tab(undefined);
  // The hash of this test's session id, as in 0.3.10.
  assert.equal(window.name, '"amber"');
});

test('cd to another project changes the color, and back again', async () => {
  const { machine, roots } = projects(2);
  const window = new Hyper({ machine }).window();
  const uid = await window.tab(roots[0]);
  const before = window.color;
  assert.notEqual(await window.cd(uid, roots[1]), before);
  assert.equal(await window.cd(uid, roots[0]), before);
});

test('the default CSS has a 3px border, the glow and the tab tint, and no badge', () => {
  const { css } = new Hyper();
  assert.ok(css.startsWith('/* user css */'), 'keeps the CSS it was given');
  assert.match(css, /inset 0 0 0 3px var\(--tint-color, transparent\)/);
  assert.match(css, /inset 0 0 28px -10px var\(--tint-glow, transparent\)/);
  assert.match(css, /\.tab_tab\.tab_active \{\s*background: linear-gradient\(180deg, var\(--tint-tab-bg, transparent\), transparent\)/);
  assert.doesNotMatch(css, /::after/);
  assert.doesNotMatch(css, /position:/, 'overriding position collapses the terminal (0.3.0)');
});

test('the page gets the color, a 33% glow, a 13% tab tint and the name', async () => {
  const { machine, roots } = projects(1);
  const window = new Hyper({ machine }).window();
  await window.tab(roots[0]);
  assert.deepEqual(window.vars, {
    '--tint-color': window.color,
    '--tint-glow': `${window.color}55`,
    '--tint-tab-bg': `${window.color}22`,
    '--tint-name': window.name,
  });
});
