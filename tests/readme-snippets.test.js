'use strict';

// Runs the shell snippets from the README in the real shells. A shell that is
// not installed is skipped.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const README = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
const snippet = (language) => README.split(`\n\`\`\`${language}\n`)[1].split('\n```')[0];
const has = (shell) => spawnSync(shell, ['-c', 'exit 0']).status === 0;

const NAMES = ['plain', 'a b', '100%', '50%25off', 'c#sharp', 'what?now', 'semi;colon', 'a+b&c',
  '[x] (y)', 'back\\slash', "it's", 'é', '日本', '😀'];

const SHELLS = {
  zsh: { args: ['-f', '-c'], report: '_osc7_cwd' },
  bash: { args: ['--norc', '--noprofile', '-c'], report: '_osc7_cwd' },
  fish: { args: ['--no-config', '-i', '-c'], report: 'emit fish_prompt' },
};

function run(shell, args, options) {
  const result = spawnSync(shell, args, { encoding: 'utf8', timeout: 20000, ...options });
  assert.equal(result.error, undefined);
  return result.stdout;
}

Object.keys(SHELLS).forEach((shell) => {
  test(`${shell}: every folder name arrives unharmed`, { skip: !has(shell) }, () => {
    const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'windowtint-')));
    try {
      const { args, report } = SHELLS[shell];
      for (const name of NAMES) {
        const folder = path.join(temp, name);
        fs.mkdirSync(folder);
        const env = { ...process.env, PWD: folder };
        const output = run(shell, [...args, `${snippet(shell)}\n${report}`], { cwd: folder, env });
        const [, host, encoded] = /\x1b\]7;file:\/\/([^/]*)(\/[A-Za-z0-9/._~%-]*)\x1b\\$/.exec(output);
        assert.ok(host, 'names the computer');
        assert.equal(decodeURIComponent(encoded), folder);
      }
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
});

/** What an interactive bash prints when its rc file is this and it runs `false`. */
function bashPrompt(rc) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'windowtint-'));
  try {
    const file = path.join(temp, 'rc');
    fs.writeFileSync(file, rc);
    return run('bash', ['--noprofile', '--rcfile', file, '-i'], { input: 'false\nexit\n' });
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

test('bash: the snippet keeps PROMPT_COMMAND and the exit code', { skip: !has('bash') }, () => {
  for (const before of [
    'PROMPT_COMMAND=\'echo "status=$?"\'',
    'PROMPT_COMMAND=(\'echo "status=$?"\' \'echo second\')',
  ]) {
    const output = bashPrompt(`${before}\n${snippet('bash')}`);
    assert.match(output, /status=0\n/);
    assert.match(output, /status=1\n/, 'the code of `false`');
    assert.match(output, /\x1b\]7;file:/);
  }
});

test('bash: loading the snippet twice reports once', { skip: !has('bash') }, () => {
  const output = bashPrompt(`${snippet('bash')}\n${snippet('bash')}\necho "[$PROMPT_COMMAND]"`);
  assert.match(output, /\[_osc7_cwd\]/);
});

test('zsh: the snippet keeps the exit code for the prompt', { skip: !has('zsh') }, () => {
  const output = run('zsh', ['-f', '-i'], {
    input: `${snippet('zsh')}\nprecmd() { print -r "status=$?" }\nfalse\nexit\n` });
  assert.match(output, /status=1\n/);
});
