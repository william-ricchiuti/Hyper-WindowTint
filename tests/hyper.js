'use strict';

/**
 * A small stand-in for Hyper, so the plugin can be tested without Electron.
 *
 * Hyper loads the plugin twice: once in the main process and once in each
 * window (the renderer). The two copies share nothing and only talk through
 * `rpc` messages. Each copy here runs in its own `vm` context with its own
 * globals, and messages are copied as JSON and delivered later, as they are
 * between real processes.
 *
 * Behavior copied from Hyper v3.4.1 (https://github.com/vercel/hyper):
 * - app/ui/window.ts: `new` calls decorateSessionOptions, then
 *   `sessions.set`, then emits `session add`, all in one go. A tab that exits
 *   emits `session exit` and leaves `win.sessions`. Closing a window empties
 *   `win.sessions` without any `session exit`.
 * - app/plugins.ts: decorateConfig is only ever called in the main process.
 *   Every successful plugin update calls onUnload, loads the files again, and
 *   calls onWindow for each open window.
 * - lib/utils/plugins.ts, lib/index.tsx: View > Reload calls
 *   onRendererUnload, loads the files again and calls onRendererWindow. The
 *   page, the store and `window.rpc` stay as they were.
 * - Hyper 4's app/rpc.ts: `rpc` has no `removeListener` of its own, only the
 *   `emitter` inside it does. `hyper4: true` gives windows that shape.
 * - lib/utils/rpc.ts: `emit` throws "Not ready" until the window has its id.
 */

const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Set PLUGIN=/path/to/another/index.js to run the tests on another version.
const PLUGIN = path.resolve(process.env.PLUGIN || path.join(__dirname, '..', 'index.js'));
const SOURCE = fs.readFileSync(PLUGIN, 'utf8');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Long enough for any message or disk lookup without a delay to finish. It
// counts turns of the event loop, not milliseconds, so a slow computer can't
// make a test fail.
const settle = async () => {
  for (let i = 0; i < 60; i++) await new Promise(setImmediate);
};
const copy = (value) => (value === undefined ? {} : JSON.parse(JSON.stringify(value)));

/** An operating system with a made-up disk, so paths are the same everywhere. */
class Machine {
  constructor({ platform = 'darwin', home = '/Users/will', hostname = 'Mac.local' } = {}) {
    this.platform = platform;
    this.home = home;
    this.hostname = hostname;
    this.dirs = new Set([home]);
    this.links = new Map(); // link -> real folder
    this.delays = new Map(); // folder -> ms its lookup takes
    this.touched = []; // every path the plugin asked the disk about
    this.path = platform === 'win32' ? path.win32 : path.posix;
  }

  mkdir(...dirs) { dirs.forEach((dir) => this.dirs.add(dir)); }
  gitInit(...dirs) { dirs.forEach((dir) => this.mkdir(dir, this.path.join(dir, '.git'))); }

  modules() {
    const missing = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
    const resolve = (p) => {
      let real = this.path.normalize(p);
      if (real.length > 1) real = real.replace(/[\\/]$/, '');
      this.links.forEach((target, link) => {
        if (real === link || real.startsWith(`${link}/`)) real = target + real.slice(link.length);
      });
      return real;
    };
    const lookup = async (p) => {
      this.touched.push(p);
      const real = resolve(p);
      if (this.delays.has(real)) await sleep(this.delays.get(real));
      else await new Promise(setImmediate);
      if (!this.dirs.has(real)) throw missing(p);
      return real;
    };
    return {
      path: this.path,
      os: { homedir: () => this.home, hostname: () => this.hostname },
      fs: { promises: { realpath: lookup, access: async (p) => { await lookup(p); } } },
    };
  }

  /** Load a fresh copy of the plugin into a process of this machine. */
  load(context, source = SOURCE) {
    const modules = this.modules();
    const module = { exports: {} };
    const run = vm.runInContext(`(function (module, exports, require) {${source}\n})`, context);
    run(module, module.exports, (name) => {
      if (!modules[name]) throw new Error(`Cannot find module '${name}'`);
      return modules[name];
    });
    return module.exports;
  }

  /** A new process: its own globals, none of them shared. */
  process(extra = {}) {
    return vm.createContext(Object.assign({
      console, setTimeout, clearTimeout, setInterval, clearInterval, setImmediate, URL,
      process: { platform: this.platform, env: { HOME: this.home } },
    }, extra));
  }
}

/** One Hyper window: the main-process half and the renderer half. */
class HyperWindow {
  constructor(hyper) {
    this.hyper = hyper;
    this.id = hyper.nextWindow;
    this.nextUid = 0;
    this.destroyed = false;

    // Main-process side: the BrowserWindow object that plugins get.
    const rpc = new EventEmitter();
    const receive = rpc.emit.bind(rpc);
    rpc.emit = (channel, data) => {
      if (this.destroyed) return;
      const message = copy(data);
      this.sent.push([channel, message]);
      setImmediate(() => this.client.emitter.emit(channel, message));
    };
    this.sent = [];
    this.emitter = rpc; // where the listeners are, in either shape
    const rpc4 = { emitter: rpc, on: (...args) => { rpc.on(...args); return rpc4; }, emit: rpc.emit };
    this.win = { rpc: hyper.hyper4 ? rpc4 : rpc, sessions: new Map(), isDestroyed: () => this.destroyed };
    if (hyper.noSessionsMap) delete this.win.sessions;
    this.sessions = new Map();

    // Renderer side: `window.rpc`, the store, and the page's CSS variables.
    this.client = {
      emitter: new EventEmitter(),
      ready: false,
      on(event, fn) { this.emitter.on(event, fn); },
      removeListener(event, fn) { this.emitter.removeListener(event, fn); },
      emit(event, data) {
        if (!this.ready) throw new Error('Not ready');
        const message = copy(data);
        setImmediate(() => receive(event, message));
      },
    };
    this.vars = {};
    this.painted = []; // every color shown, in order
    const style = {
      setProperty: (name, value) => {
        this.vars[name] = value;
        if (name === '--tint-color') this.painted.push(value);
      },
    };
    this.state = { sessions: { activeUid: null } };
    this.store = { getState: () => this.state, dispatch: (action) => this.dispatch(action) };
    this.page = { document: { documentElement: { style } } };
    this.context = hyper.machine.process(this.page);
    this.context.window = this.context;
    this.renderer = hyper.machine.load(this.context, hyper.source);
    this.context.rpc = this.client;
    this.context.store = this.store;
    this.dispatch({ type: 'CONFIG_LOAD' });
    this.client.ready = true;
    this.client.on('session add', ({ uid }) => this.dispatch({ type: 'SESSION_ADD', uid }));
    this.client.on('session exit', ({ uid }) => this.dispatch({ type: 'SESSION_PTY_EXIT', uid }));
  }

  dispatch(action) {
    this.renderer.middleware(this.store)((action_) => {
      if (action_.type === 'SESSION_ADD' || action_.type === 'SESSION_SET_ACTIVE') {
        this.state = { sessions: { activeUid: action_.uid } };
      }
    })(action);
  }

  /** Open a tab without waiting for its color. */
  openTab(cwd) {
    const { main } = this.hyper;
    const uid = `${this.hyper.machine.hostname}-${this.id}-${this.nextUid++}`;
    const options = main.decorateSessionOptions({ uid, cwd, shell: '' });
    this.sessions.set(uid, {});
    if (this.win.sessions) this.win.sessions.set(uid, {});
    this.win.rpc.emit('session add', { uid: options.uid });
    return uid;
  }

  async tab(cwd) {
    const uid = this.openTab(cwd);
    await settle();
    return uid;
  }

  async focus(uid) {
    this.dispatch({ type: 'SESSION_SET_ACTIVE', uid });
    await settle();
    return this.color;
  }

  async exitTab(uid) {
    this.win.rpc.emit('session exit', { uid });
    this.sessions.delete(uid);
    if (this.win.sessions) this.win.sessions.delete(uid);
    await settle();
  }

  close() {
    this.destroyed = true;
    this.emitter.removeAllListeners();
    if (this.win.sessions) this.win.sessions.clear();
  }

  /** View > Reload (Cmd+Shift+R). */
  async reload() {
    this.renderer.onRendererUnload(this.context);
    this.renderer = this.hyper.machine.load(this.context, this.hyper.source);
    if (this.renderer.onRendererWindow) this.renderer.onRendererWindow(this.context);
    await settle();
  }

  /**
   * The terminal of a tab. `print` stands for the shell printing an OSC 7
   * report; it runs the handlers as xterm.js does: newest first, stopping at
   * the first one that returns true.
   */
  terminal(uid) {
    const handlers = [];
    const term = {
      parser: {
        registerOscHandler: (id, fn) => {
          handlers.push(fn);
          return { dispose: () => handlers.splice(handlers.indexOf(fn), 1) };
        },
      },
    };
    const React = { PureComponent: class { constructor(props) { this.props = props; } } };
    const Term = this.renderer.decorateTerm(class {}, { React });
    const component = new Term({ uid });
    return {
      handlers,
      mount: () => component.onDecorated({ term }),
      unmount: () => component.componentWillUnmount(),
      print: (value) => {
        for (let i = handlers.length - 1; i >= 0; i--) if (handlers[i](value) === true) return;
      },
    };
  }

  /** Have the tab's shell report a folder, then wait for the new color. */
  async report(uid, url) {
    const terminal = this.terminal(uid);
    terminal.mount();
    terminal.print(url);
    terminal.unmount();
    await settle();
    return this.color;
  }

  cd(uid, cwd) { return this.report(uid, `file://${this.hyper.machine.hostname}${cwd}`); }

  get color() { return this.vars['--tint-color']; }
  get name() { return this.vars['--tint-name']; }
}

/** A running Hyper app. */
class Hyper {
  constructor({ windowTint, machine = new Machine(), noSessionsMap = false, hyper4 = false, source = SOURCE } = {}) {
    this.machine = machine;
    this.noSessionsMap = noSessionsMap;
    this.hyper4 = hyper4;
    this.source = source;
    this.config = { css: '/* user css */' };
    if (windowTint !== undefined) this.config.windowTint = windowTint;
    this.windows = [];
    this.nextWindow = 0;
    this.warnings = [];
    const warn = (message) => this.warnings.push(message);
    this.context = machine.process({ console: { ...console, warn } });
    this.main = machine.load(this.context, source);
    this.decoratedConfig();
  }

  decoratedConfig() { return this.main.decorateConfig(copy(this.config)); }
  get css() { return this.decoratedConfig().css; }

  window() {
    this.nextWindow += 1;
    const window = new HyperWindow(this);
    this.windows.push(window);
    this.main.onWindow(window.win);
    return window;
  }

  /** Saving the config file: the main process reads it again. */
  async saveConfig(windowTint) {
    this.config.windowTint = windowTint;
    this.decoratedConfig();
    await settle();
  }

  /** Plugins > Update, optionally to another version of the file. */
  async updatePlugins(source = this.source) {
    this.main.onUnload({});
    this.source = source;
    this.main = this.machine.load(this.context, source);
    this.windows.filter((w) => !w.destroyed).forEach((w) => this.main.onWindow(w.win));
    this.decoratedConfig();
    await settle();
  }
}

module.exports = { Hyper, Machine, settle, sleep };
