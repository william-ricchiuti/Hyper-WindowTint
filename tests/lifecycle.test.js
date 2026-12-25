'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { Hyper, Machine, settle } = require('./hyper');

function setUp(options) {
  const machine = new Machine();
  const roots = Array.from({ length: 16 }, (_, i) => `/Users/will/code/p${i}`);
  machine.gitInit(...roots);
  const hyper = new Hyper({ machine, ...options });
  return { hyper, machine, roots, window: hyper.window() };
}

/** Switch to each tab in turn and list the colors. */
async function look(window, uids) {
  const colors = [];
  for (const uid of uids) colors.push(await window.focus(uid));
  return colors;
}

async function open(window, folders) {
  const uids = [];
  for (const folder of folders) uids.push(await window.tab(folder));
  return uids;
}

test('View > Reload keeps every tab\'s color', async () => {
  const { window, roots } = setUp();
  const uids = await open(window, [roots[0], roots[1], roots[0]]);
  const before = await look(window, uids);
  await window.reload();
  assert.deepEqual(await look(window, uids), before);
});

test('a plugin update keeps every project\'s color', async () => {
  const { hyper, window, roots } = setUp();
  const uids = await open(window, [roots[0], roots[1]]);
  const before = await look(window, uids);
  await hyper.updatePlugins();
  uids.push(await window.tab(roots[1]));
  assert.deepEqual(await look(window, uids), [...before, before[1]]);
  await window.reload();
  assert.deepEqual(await look(window, uids), [...before, before[1]]);
});

test('a custom palette survives a plugin update and a reload', async () => {
  const palette = [{ name: 'red', hex: '#ef4444' }, { name: 'blue', hex: '#3b82f6' }];
  const { hyper, window, roots } = setUp({ windowTint: { palette } });
  const uids = await open(window, [roots[0], roots[1]]);
  const before = await look(window, uids);
  assert.equal(new Set(before).size, 2);
  await hyper.updatePlugins();
  await window.reload();
  assert.deepEqual(await look(window, uids), before);
});

test('updates do not pile up listeners', async () => {
  const { hyper, window, roots } = setUp();
  await window.tab(roots[0]);
  for (let i = 0; i < 3; i++) {
    await hyper.updatePlugins();
    await window.reload();
  }
  window.win.rpc.eventNames().forEach((event) => {
    assert.equal(window.win.rpc.listenerCount(event), 1, `main: ${String(event)}`);
  });
  window.client.emitter.eventNames().forEach((event) => {
    assert.equal(window.client.emitter.listenerCount(event), 1, `window: ${String(event)}`);
  });
});

test('a new tab is painted once, in its final color', async () => {
  const { window, roots } = setUp();
  await window.tab(roots[0]);
  window.painted.length = 0;
  await window.tab(roots[1]);
  assert.deepEqual(window.painted, [window.color]);
});

test('a 13th project takes the color of a project whose tab was closed', async () => {
  const { window, roots } = setUp();
  const uids = await open(window, roots.slice(0, 12));
  const colors = await look(window, uids);
  await window.exitTab(uids[3]);
  await window.tab(roots[12]);
  assert.equal(window.color, colors[3]);
});

test('closing a whole window frees its colors too', async () => {
  const { hyper, window, roots } = setUp();
  const other = hyper.window();
  const uids = await open(window, roots.slice(0, 11));
  const kept = await look(window, uids);
  await other.tab(roots[11]);
  const freed = other.color;
  other.close();
  await window.tab(roots[12]);
  assert.equal(window.color, freed);
  assert.ok(!kept.includes(freed));
});

test('visiting many plain folders in one tab does not use the colors up', async () => {
  const { machine, window, roots } = setUp();
  const uid = await window.tab(roots[0]);
  for (let i = 0; i < 14; i++) {
    machine.mkdir(`/Users/will/plain${i}`);
    await window.cd(uid, `/Users/will/plain${i}`);
  }
  await window.cd(uid, roots[0]);
  const uids = await open(window, roots.slice(1, 12));
  assert.equal(new Set(await look(window, [uid, ...uids])).size, 12);
});

test('reopening a closed project brings its color back', async () => {
  const { window, roots } = setUp();
  const [first] = await open(window, [roots[0], roots[1]]);
  const color = await window.focus(first);
  await window.exitTab(first);
  await window.tab(roots[2]);
  await window.tab(roots[0]);
  assert.equal(window.color, color);
});

test('a color is sent only to the window that has the tab', async () => {
  const { hyper, window, roots } = setUp();
  const other = hyper.window();
  await window.tab(roots[0]);
  assert.deepEqual(other.sent, []);
});

test('a tab the main process never saw gets a color after a reload', async () => {
  // As when the plugin is installed while Hyper is already running.
  const { window } = setUp();
  window.win.sessions.set('older-tab', {});
  window.dispatch({ type: 'SESSION_ADD', uid: 'older-tab' });
  assert.equal(window.color, undefined);
  await window.reload();
  assert.match(window.color, /^#/);
});

test('works on a Hyper without win.sessions', async () => {
  const { hyper, window, roots } = setUp({ noSessionsMap: true });
  const other = hyper.window();
  const uids = await open(window, [roots[0], roots[1]]);
  await other.tab(roots[0]);
  const before = await look(window, uids);
  assert.equal(new Set(before).size, 2);
  assert.equal(other.color, before[0]);
  await window.reload();
  assert.deepEqual(await look(window, uids), before);
});

test('a failing window or bad input never throws into Hyper', async () => {
  const { hyper, window, roots } = setUp();
  const { main } = hyper;
  assert.equal(main.decorateSessionOptions(undefined), undefined);
  assert.deepEqual(main.decorateSessionOptions({ uid: 'x', cwd: 7 }), { uid: 'x', cwd: 7 });
  main.onWindow(undefined);
  main.onWindow({});
  main.onWindow({ rpc: { on() { throw new Error('no'); } }, isDestroyed: () => false });
  ['cwd-change', 'sync'].forEach((event) => {
    [undefined, null, 3, {}, { uid: 'x', cwd: {} }].forEach((payload) => {
      window.win.rpc.listeners(`windowtint:${event}`).forEach((listener) => listener(payload));
    });
  });
  window.client.emitter.emit('windowtint:color', undefined);
  window.win.rpc.emit = () => { throw new Error('window is gone'); };
  window.win.sessions.set('y', {});
  main.decorateSessionOptions({ uid: 'y', cwd: roots[0] });
  hyper.config.windowTint = { palette: [{ name: 'red', hex: '#ff0000' }] };
  hyper.decoratedConfig();
  main.onUnload();
  // An unhandled rejection or a throw in a callback would fail the test here.
  await settle();
});
