'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { Hyper, Machine, settle, sleep } = require('./hyper');

const CODE = '/Users/will/code';

function setUp(options) {
  const machine = new Machine(options);
  machine.gitInit(`${CODE}/a`, `${CODE}/b`);
  const hyper = new Hyper({ machine });
  return { hyper, machine, window: hyper.window() };
}

/** The color of a new tab in this folder. */
async function tabColor(window, folder) {
  await window.tab(folder);
  return window.color;
}

for (const name of ['100%', '100%done', '50%off', '100%abc', 'c#sharp', 'what?now', 'a b', 'a+b&c',
  'semi;colon', 'back\\slash', 'é', '日本', '😀']) {
  test(`a folder called ${name} is recognized, raw and percent-encoded`, async () => {
    const { machine, window } = setUp();
    const folder = `${CODE}/${name}`;
    machine.gitInit(folder);
    const expected = await tabColor(window, folder);
    const uid = await window.tab(`${CODE}/a`);
    assert.notEqual(window.color, expected);
    assert.equal(await window.report(uid, `file://Mac.local${folder}`), expected);
    await window.cd(uid, `${CODE}/a`);
    const encoded = folder.split('/').map(encodeURIComponent).join('/');
    assert.equal(await window.report(uid, `file://Mac.local${encoded}`), expected);
  });
}

test('reports that are not file URLs are ignored', async () => {
  const { window } = setUp();
  const uid = await window.tab(`${CODE}/a`);
  const before = window.color;
  for (const report of ['', 'file://', 'file://host', 'http://Mac.local/Users', `${CODE}/b`]) {
    assert.equal(await window.report(uid, report), before, report);
  }
});

test('a folder on another computer is not the local folder with the same path', async () => {
  const { machine, window } = setUp();
  const local = await tabColor(window, `${CODE}/a`);
  const uid = await window.tab(`${CODE}/b`);
  machine.touched.length = 0;
  assert.notEqual(await window.report(uid, `file://prod.example.com${CODE}/a`), local);
  assert.deepEqual(machine.touched, [], 'the local disk is left alone');
  const remote = window.color;
  assert.notEqual(await window.report(uid, `file://other.example.com${CODE}/a`), remote);
  assert.equal(await window.report(uid, `file://prod.example.com${CODE}/a/`), remote);
  assert.equal(await window.cd(uid, `${CODE}/a`), local, 'back from ssh');
});

test('this computer is recognized under its other names', async () => {
  const { machine, window } = setUp();
  const expected = await tabColor(window, `${CODE}/a`);
  const uid = await window.tab(`${CODE}/b`);
  const other = window.color;
  for (const host of ['', 'localhost', '127.0.0.1', '[::1]', 'Mac.local', 'mac', 'MAC.lan']) {
    assert.equal(await window.report(uid, `file://${host}${CODE}/a`), expected, `host "${host}"`);
    assert.equal(await window.cd(uid, `${CODE}/b`), other);
  }
  // The network gives the Mac a new name; the open shell keeps the old one.
  machine.hostname = 'dhcp-12.office.example';
  assert.equal(await window.report(uid, `file://Mac.local${CODE}/a`), expected);
  assert.equal(await window.report(uid, `file://dhcp-12.office.example${CODE}/b`), other);
});

test('a shell from before the computer got a new name is still local', async () => {
  const { machine, window } = setUp();
  const expected = await tabColor(window, `${CODE}/a`);
  const uid = await window.tab(`${CODE}/b`);
  machine.hostname = 'dhcp-12.office.example';
  assert.equal(await window.report(uid, `file://Mac.local${CODE}/a`), expected);
});

test('IP addresses are compared whole', async () => {
  const { window } = setUp({ hostname: '192.168.1.9' });
  const local = await tabColor(window, `${CODE}/a`);
  const uid = await window.tab(`${CODE}/b`);
  assert.equal(await window.report(uid, `file://192.168.1.9${CODE}/a`), local);
  await window.cd(uid, `${CODE}/b`);
  assert.notEqual(await window.report(uid, `file://192.168.1.5${CODE}/a`), local);
});

test('a slow folder does not overrule the one entered after it', async () => {
  const { machine, window } = setUp();
  machine.delays.set(`${CODE}/b`, 20);
  const uid = await window.tab(`${CODE}/a`);
  const expected = window.color;
  await window.cd(uid, `${CODE}/b`);
  await window.cd(uid, `${CODE}/a`);
  await sleep(120);
  await settle();
  assert.equal(window.color, expected);
});

test('reports of one slow folder share a single lookup', async () => {
  const { machine, window } = setUp();
  const uid = await window.tab(`${CODE}/a`);
  machine.delays.set(`${CODE}/b`, 20);
  machine.touched.length = 0;
  for (let i = 0; i < 5; i++) await window.cd(uid, `${CODE}/b`);
  assert.equal(machine.touched.filter((p) => p === `${CODE}/b`).length, 1);
});

test('git init is noticed in a folder visited before', async () => {
  const { machine, window } = setUp();
  machine.mkdir(`${CODE}/fresh`, `${CODE}/fresh/src`);
  const uid = await window.tab(`${CODE}/fresh`);
  const root = window.color;
  assert.notEqual(await window.cd(uid, `${CODE}/fresh/src`), root);
  machine.gitInit(`${CODE}/fresh`);
  assert.equal(await window.cd(uid, `${CODE}/fresh/src`), root);
});

test('a slash at the end makes no difference', async () => {
  const { machine, window } = setUp();
  machine.mkdir('/Users/will/notes');
  const expected = await tabColor(window, '/Users/will/notes');
  assert.equal(await tabColor(window, '/Users/will/notes/'), expected);
  // Also for a folder that can't be looked up.
  const gone = await tabColor(window, '/nowhere/at/all');
  assert.equal(await tabColor(window, '/nowhere/at/all/'), gone);
});

test('the search for .git stops at the home folder, also when that is a link', async () => {
  const machine = new Machine({ home: '/home/will' });
  machine.dirs.delete('/home/will');
  machine.links.set('/home/will', '/data/will');
  machine.gitInit('/data');
  machine.mkdir('/data/will', '/data/will/x', '/data/will/y');
  const window = new Hyper({ machine }).window();
  assert.notEqual(await tabColor(window, '/home/will/x'), await tabColor(window, '/home/will/y'));
});

test('Windows: drive letters work, and network paths are never looked up', async () => {
  const machine = new Machine({ platform: 'win32', home: 'C:\\Users\\will', hostname: 'DESKTOP' });
  machine.gitInit('C:\\code\\a', 'C:\\code\\b');
  const window = new Hyper({ machine }).window();
  const expected = await tabColor(window, 'C:\\code\\a');
  const uid = await window.tab('C:\\code\\b');
  assert.equal(await window.report(uid, 'file://DESKTOP/C:/code/a'), expected);
  machine.touched.length = 0;
  for (const report of ['file:////evil/share/x', 'file:///%5C%5Cevil/share', 'file:///%5Cevil/share',
    'file://localhost//evil/share', 'file://evil/share/x']) {
    await window.report(uid, report);
  }
  assert.deepEqual(machine.touched, []);
});

test('finds .git folders and .git files on a real disk', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'windowtint-'));
  try {
    fs.mkdirSync(path.join(temp, 'repo', '.git'), { recursive: true });
    fs.mkdirSync(path.join(temp, 'repo', 'src', 'deep'), { recursive: true });
    fs.mkdirSync(path.join(temp, 'worktree', 'src'), { recursive: true });
    fs.writeFileSync(path.join(temp, 'worktree', '.git'), 'gitdir: elsewhere\n');
    const machine = new Machine();
    machine.modules = () => ({ fs, os, path });
    const window = new Hyper({ machine }).window();
    const colors = [];
    for (const folder of ['repo', 'repo/src/deep', 'worktree', 'worktree/src']) {
      const painted = window.painted.length;
      window.openTab(path.join(temp, folder));
      // A tab is painted when its color arrives. Allow a slow disk 5 s.
      for (let i = 0; i < 500 && window.painted.length === painted; i++) await sleep(10);
      colors.push(window.color);
    }
    assert.equal(colors[0], colors[1]);
    assert.equal(colors[2], colors[3]);
    assert.notEqual(colors[0], colors[2]);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('other plugins still see the folder reports', async () => {
  const { window } = setUp();
  const uid = await window.tab(`${CODE}/a`);
  const terminal = window.terminal(uid);
  let seen = 0;
  terminal.handlers.push(() => { seen += 1; return false; });
  terminal.mount();
  terminal.print(`file://Mac.local${CODE}/b`);
  assert.equal(seen, 1);
  terminal.unmount();
  assert.equal(terminal.handlers.length, 1, 'only the plugin\'s own handler is removed');
});

test('a tab in a repo behind a symlink keeps its color when its folder is deleted', async () => {
  const { machine, window } = setUp();
  machine.links.set('/Users/will/link', CODE);
  machine.mkdir(`${CODE}/a/src`);
  const uid = await window.tab('/Users/will/link/a/src');
  const before = window.color;
  machine.dirs.delete(`${CODE}/a/src`);
  assert.equal(await window.cd(uid, '/Users/will/link/a/src'), before);
});

test('a report with an impossibly long path is ignored', async () => {
  const { machine, window } = setUp();
  const uid = await window.tab(`${CODE}/a`);
  const before = window.color;
  machine.touched.length = 0;
  assert.equal(await window.cd(uid, '/a'.repeat(50000)), before);
  assert.deepEqual(machine.touched, []);
});
