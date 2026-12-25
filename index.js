'use strict';

/**
 * hyper-windowtint
 *
 * Gives each project folder a color from a 12-color palette and paints the
 * window border and the active tab's background in the color of the project
 * the active tab is in. Optionally shows the color's name in the top-right
 * corner (`config.windowTint.showBadge`).
 *
 * A project is the nearest folder with a `.git`, looking upward from the
 * tab's folder; without one, the folder itself is the project.
 *
 * Hyper loads this file twice: once in its main process and once in every
 * window (the renderer). The two copies share no variables. They talk with
 * messages over `rpc`:
 *
 *   main -> window   windowtint:color       this tab has this color
 *   window -> main   windowtint:cwd-change  this tab's shell changed folder
 *   window -> main   windowtint:sync        send me all my tabs' colors again
 *
 * The main process picks every color, because only it sees the user's
 * palette (Hyper calls decorateConfig there and nowhere else) and all
 * windows at once. The window only paints what it is told.
 */

// ---------------------------------------------------------------------------
// Curated palette — Tailwind 400s, picked for distinctness on dark backgrounds.
// ---------------------------------------------------------------------------
const DEFAULT_PALETTE = [
  { name: 'rose',    hex: '#fb7185' },
  { name: 'orange',  hex: '#fb923c' },
  { name: 'amber',   hex: '#fbbf24' },
  { name: 'lime',    hex: '#a3e635' },
  { name: 'emerald', hex: '#34d399' },
  { name: 'teal',    hex: '#2dd4bf' },
  { name: 'cyan',    hex: '#22d3ee' },
  { name: 'sky',     hex: '#38bdf8' },
  { name: 'indigo',  hex: '#818cf8' },
  { name: 'violet',  hex: '#a78bfa' },
  { name: 'fuchsia', hex: '#e879f9' },
  { name: 'pink',    hex: '#f472b6' },
];

// ---------------------------------------------------------------------------
// Text → palette index (FNV-1a, no native deps).
// ---------------------------------------------------------------------------
function hashToIndex(str, mod) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) % mod;
}

// Normalize a possibly-8-digit hex (#RRGGBBAA) to #RRGGBB and append an
// explicit 2-char alpha. Without this, composing `color.hex + '55'` against a
// user-supplied 8-digit hex produced an invalid 10-char color string.
function withAlpha(hex, alpha) {
  if (typeof hex !== 'string') return hex;
  const m = hex.match(/^#([0-9a-fA-F]{6})(?:[0-9a-fA-F]{2})?$/);
  if (!m) return hex;
  return '#' + m[1] + alpha;
}

// ---------------------------------------------------------------------------
// User config
// ---------------------------------------------------------------------------
const DEFAULT_BORDER_WIDTH = '3px';

// The width goes straight into the CSS, where one bad value would drop the
// border and the glow without a word. Take a number of pixels, a length or a
// function like calc(), and use the default for anything else.
function readBorderWidth(value) {
  const text = typeof value === 'number' ? String(value) : value;
  if (typeof text !== 'string') return DEFAULT_BORDER_WIDTH;
  const width = text.trim();
  if (/^(\d+\.?\d*|\.\d+)$/.test(width)) return `${width}px`;
  if (/^(\d+\.?\d*|\.\d+)(px|r?em|ch|ex|pt|pc|in|cm|mm|vw|vh|vmin|vmax)$/i.test(width)) return width;
  if (/^(calc|min|max|clamp|var)\([^;{}]*\)$/i.test(width)) return width;
  return DEFAULT_BORDER_WIDTH;
}

// `#` is optional, `#rgb` becomes `#rrggbb`, and a color without a name goes
// by its hex. Entries without a usable color are skipped, with one warning.
// Hyper reads the config many times, so don't repeat the same warning.
let lastWarning = '';

function readPalette(value) {
  if (!Array.isArray(value)) return DEFAULT_PALETTE;
  const palette = [];
  const skipped = [];
  value.forEach((item, i) => {
    const match = item && typeof item.hex === 'string' && /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(item.hex);
    if (!match) {
      skipped.push(i + 1);
      return;
    }
    const digits = match[1].length === 3 ? match[1].replace(/./g, '$&$&') : match[1];
    const hex = `#${digits}`;
    const named = typeof item.name === 'string' && item.name.trim();
    palette.push({ name: named ? item.name : hex, hex });
  });
  const warning = skipped.length
    ? `hyper-windowtint: skipped palette entries without a usable hex color: number ${skipped.join(', ')}`
    : '';
  if (warning && warning !== lastWarning) console.warn(warning);
  lastWarning = warning;
  return palette.length ? palette : DEFAULT_PALETTE;
}

function readUserConfig(config) {
  const u = (config && config.windowTint) || {};
  return {
    palette: readPalette(u.palette),
    borderWidth: readBorderWidth(u.borderWidth),
    showBadge: u.showBadge === true,
    glow: u.glow !== false,
  };
}

// ===========================================================================
// MAIN-PROCESS SECTION
// ===========================================================================

// Hyper loads this file again after every plugin update, even when nothing
// changed. The state lives on `globalThis` so projects keep their colors when
// that happens. It holds data only: a function in here would keep the old
// copy of the plugin alive.
const STATE_KEY = Symbol.for('hyper-windowtint.main.v1');

function mainState() {
  if (!globalThis[STATE_KEY]) {
    globalThis[STATE_KEY] = {
      palette: DEFAULT_PALETTE,
      slots: new Map(), // project → index into the palette
      recent: new Set(), // slots, the one used longest ago first
      tabs: new Map(), // session uid → { project, request }
      windows: new Set(),
      hostnames: new Set(), // names this computer has had, see below
    };
  }
  return globalThis[STATE_KEY];
}

function openWindows() {
  const { windows } = mainState();
  windows.forEach((win) => { if (win.isDestroyed()) windows.delete(win); });
  return Array.from(windows);
}

// `win.sessions` is Hyper's own list of the window's open tabs. Asking it is
// safer than counting `session exit` messages, because Hyper sends none when
// a whole window closes. If a Hyper version has no such list, treat every tab
// we know of as open and let each window ignore the ones it doesn't have.
function tabsIn(win) {
  return Array.from((win.sessions || mainState().tabs).keys());
}

function forgetClosedTabs() {
  const { tabs } = mainState();
  const open = new Set();
  openWindows().forEach((win) => tabsIn(win).forEach((uid) => open.add(uid)));
  Array.from(tabs.keys()).forEach((uid) => { if (!open.has(uid)) dropTab(uid); });
}

function dropTab(uid) {
  const { tabs } = mainState();
  markUsed(tabs.get(uid).project);
  tabs.delete(uid);
}

// A project's color was in use until now: move its slot to the end of the line.
function markUsed(project) {
  const { slots, recent } = mainState();
  if (!slots.has(project)) return;
  recent.delete(slots.get(project));
  recent.add(slots.get(project));
}

function withoutEndSlash(folder) {
  return folder.replace(/(.)\/+$/, '$1');
}

// The nearest folder with a `.git` (a folder, or a file in a worktree or
// submodule), or the folder itself. Looks no higher than the home folder.
// Nothing is remembered between lookups, so `git init` and `git clone` are
// noticed at the next report.
async function findProject(folder) {
  const { access, realpath } = require('fs').promises;
  const path = require('path');
  const homedir = require('os').homedir();
  const start = await realpath(folder).catch(() => withoutEndSlash(folder));
  const home = await realpath(homedir).catch(() => homedir);
  let dir = start;
  for (;;) {
    const isRepo = await access(path.join(dir, '.git')).then(() => true, () => false);
    // `start` still has its symlinks when the folder was just deleted.
    if (isRepo) return realpath(dir).catch(() => dir);
    const parent = path.dirname(dir);
    if (dir === home || dir === parent) return start;
    dir = parent;
  }
}

// Shells may report the same folder at every prompt. Share a lookup that is
// still running, so a slow disk doesn't get a new one each time.
const lookups = new Map();

function projectOf(folder) {
  if (!lookups.has(folder)) {
    lookups.set(folder, findProject(folder).finally(() => lookups.delete(folder)));
  }
  return lookups.get(folder);
}

// Computer names are compared by their first part, because the same Mac can
// call itself `Mac.local` in one place and `Mac.lan` in another. A Mac's name
// can also change with the network while old shells keep reporting the one
// they started with, so remember every name this computer had when a tab was
// opened.
function rememberHostname() {
  const { hostnames } = mainState();
  hostnames.add(firstPart(require('os').hostname()));
  return hostnames;
}

function firstPart(hostname) {
  const name = hostname.toLowerCase();
  return /^[\d.]+$/.test(name) ? name : name.split('.')[0]; // an IP address stays whole
}

const MAX_PATH_LENGTH = 4096;

// An OSC 7 report looks like `file://hostname/path`. Returns the project, a
// promise of it, or null for a report we can't use.
function projectFromReport(report) {
  const match = /^file:\/\/([^/]*)(\/.*)$/is.exec(report);
  if (!match) return null;
  const host = firstPart(match[1]);
  let folder = match[2];
  // Paths should be percent-encoded, but many shell snippets send them raw,
  // and `100%` can't be decoded. Not using `new URL` for the same reason: it
  // cuts a raw path at `#` or `?`.
  try { folder = decodeURIComponent(folder); } catch (e) { /* it was raw */ }
  // No real path is this long. Looking for `.git` in each part of one that a
  // program made up could keep Hyper's main process busy for minutes.
  if (folder.length > MAX_PATH_LENGTH) return null;

  // Over ssh the report names the other computer. Its folders are not on
  // this disk, so never look them up here: each one is its own project, and
  // never the same as a local folder with the same path.
  const local = ['', 'localhost', '127.0.0.1', '[::1]'].includes(host);
  if (!local && !rememberHostname().has(host)) {
    return `ssh://${match[1].toLowerCase()}${withoutEndSlash(folder)}`;
  }

  if (process.platform === 'win32') {
    folder = folder.replace(/^\/([a-z]:)/i, '$1');
    // `\\server\share` would make Windows contact that server. Anything a
    // terminal displays can contain a report, so don't.
    if (/^[\\/]{2}/.test(folder)) return null;
  }
  return projectOf(folder);
}

function hexToHue(hex) {
  if (typeof hex !== 'string') return 0;
  const m = hex.match(/^#([0-9a-fA-F]{6})/);
  if (!m) return 0;
  const r = parseInt(m[1].slice(0, 2), 16) / 255;
  const g = parseInt(m[1].slice(2, 4), 16) / 255;
  const b = parseInt(m[1].slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return 0;
  let h;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return ((h * 60) % 360 + 360) % 360;
}

function hueDistance(a, b) {
  let d = Math.abs(a - b) % 360;
  if (d > 180) d = 360 - d;
  return d;
}

// Pick the unused slot whose hue is farthest from every used one. The first
// project, and any project that comes when every color is in use, gets the
// slot its path hashes to. The same projects opened in the same order
// therefore always get the same colors. The `pick:` and `tie:` prefixes are
// part of that: changing them changes everyone's colors.
function pickSlot(project, used, palette) {
  if (used.size === 0 || used.size >= palette.length) {
    return hashToIndex(`pick:${project}`, palette.length);
  }
  const hues = palette.map((color) => hexToHue(color.hex));
  let bestDistance = -1;
  let best = [];
  hues.forEach((hue, slot) => {
    if (used.has(slot)) return;
    const distance = Math.min(...Array.from(used, (other) => hueDistance(hue, hues[other])));
    if (distance > bestDistance) {
      bestDistance = distance;
      best = [];
    }
    if (distance === bestDistance) best.push(slot);
  });
  return best[hashToIndex(`tie:${project}`, best.length)];
}

// A project keeps its slot after its last tab closes, so reopening it brings
// the same color back. Once every color has been handed out, a new project
// takes the slot that no open tab has used for the longest time. So a tab
// that walks through many projects changes color each time, and going back to
// the one before still finds its color.
function slotForProject(project) {
  const { palette, slots, tabs, recent } = mainState();
  if (slots.has(project)) return slots.get(project);

  const used = new Set(slots.values());
  let slot;
  if (used.size === palette.length) {
    forgetClosedTabs();
    const open = new Set(Array.from(tabs.values(), (tab) => tab.project));
    const taken = new Set(Array.from(open, (other) => slots.get(other)));
    slot = Array.from(recent).find((candidate) => !taken.has(candidate));
    if (slot !== undefined) {
      slots.forEach((itsSlot, other) => { if (itsSlot === slot) slots.delete(other); });
    }
  }
  if (slot === undefined) slot = pickSlot(project, used, palette);
  slots.set(project, slot);
  markUsed(project);
  return slot;
}

function sendColor(uid) {
  const { palette, tabs } = mainState();
  const tab = tabs.get(uid);
  if (tab && tab.project === undefined) return; // still looking; tintTab will send it
  const project = tab && tab.project;
  // A tab without a known folder gets a color from its session id.
  const slot = project ? slotForProject(project) : hashToIndex(uid, palette.length);
  const { name, hex } = palette[slot];
  openWindows().forEach((win) => {
    if (tabsIn(win).includes(uid)) win.rpc.emit('windowtint:color', { uid, name, hex });
  });
}

function sendAllColors(win) {
  tabsIn(win).forEach(sendColor);
}

// `project` may still be a promise. A later request for the same tab wins,
// also when an earlier one on a slow disk finishes last.
async function tintTab(uid, project) {
  const { tabs } = mainState();
  const tab = tabs.get(uid) || { request: 0 };
  tabs.set(uid, tab);
  tab.request += 1;
  const { request } = tab;
  const found = await Promise.resolve(project).catch(() => null);
  if (tab.request !== request) return;
  markUsed(tab.project);
  tab.project = found || null;
  forgetClosedTabs();
  if (tabs.has(uid)) sendColor(uid);
}

function setPalette(palette) {
  const state = mainState();
  if (JSON.stringify(palette) === JSON.stringify(state.palette)) return;
  state.palette = palette;
  // Hand out the new colors in the order the projects were first opened, as
  // a restart would. Wait until Hyper has finished reading the config.
  const projects = Array.from(state.slots.keys());
  state.slots.clear();
  state.recent.clear();
  projects.forEach(slotForProject);
  setImmediate(() => {
    try { openWindows().forEach(sendAllColors); } catch (e) { /* only a tint */ }
  });
}

exports.decorateSessionOptions = (options) => {
  try {
    if (options && options.uid) {
      rememberHostname();
      const { uid, cwd } = options;
      tintTab(uid, cwd && projectOf(cwd)).catch(() => {});
    }
  } catch (e) { /* never stop a tab from opening over a tint */ }
  return options;
};

// The rpc listeners this copy of the plugin has added, per window.
const mainListeners = new WeakMap();

exports.onWindow = (win) => {
  try {
    if (!win || !win.rpc || mainListeners.has(win)) return;
    mainState().windows.add(win);
    const listeners = {
      'windowtint:cwd-change': (payload) => {
        try {
          const project = projectFromReport(payload.report);
          if (project) tintTab(payload.uid, project).catch(() => {});
        } catch (e) { /* only a tint */ }
      },
      'windowtint:sync': () => {
        try { sendAllColors(win); } catch (e) { /* only a tint */ }
      },
    };
    Object.keys(listeners).forEach((event) => win.rpc.on(event, listeners[event]));
    mainListeners.set(win, listeners);
  } catch (e) { /* never break a window over a tint */ }
};

// Hyper calls this before it loads the plugin again. Remove what belongs to
// this copy and keep the state.
exports.onUnload = () => {
  try {
    openWindows().forEach((win) => {
      const listeners = mainListeners.get(win) || {};
      // In Hyper 4 only the emitter inside `rpc` can remove a listener.
      const target = win.rpc.removeListener ? win.rpc : win.rpc.emitter;
      Object.keys(listeners).forEach((event) => target.removeListener(event, listeners[event]));
      mainListeners.delete(win);
    });
  } catch (e) { /* the old copy is going away anyway */ }
};

// ===========================================================================
// RENDERER-PROCESS SECTION
// ===========================================================================

const tabColors = new Map(); // session uid → { name, hex }
let colorListener = null;

// CSS string: quote the name and escape what would end the string early.
function cssString(text) {
  return `"${text.replace(/["\\]/g, '\\$&').replace(/\s+/g, ' ')}"`;
}

// Paint the window in the color of this tab. Until the main process has
// answered for a new tab, the window keeps the color it has.
function paintTab(uid) {
  const color = tabColors.get(uid);
  if (!color) return;
  const { style } = document.documentElement;
  style.setProperty('--tint-color', color.hex);
  style.setProperty('--tint-glow', withAlpha(color.hex, '55'));
  style.setProperty('--tint-tab-bg', withAlpha(color.hex, '22'));
  style.setProperty('--tint-name', cssString(color.name));
}

function activeTab() {
  const { sessions } = window.store.getState();
  return sessions && sessions.activeUid;
}

function listenForColors() {
  if (colorListener || typeof window === 'undefined' || !window.rpc || !window.store) return;
  colorListener = (payload) => {
    try {
      const { uid, name, hex } = payload;
      tabColors.set(uid, { name, hex });
      if (uid === activeTab()) paintTab(uid);
    } catch (e) { /* only a tint */ }
  };
  window.rpc.on('windowtint:color', colorListener);
  try {
    window.rpc.emit('windowtint:sync', {});
  } catch (e) {
    // A window that is still starting has no tabs to ask about, and its rpc
    // throws "Not ready".
  }
}

// Hyper calls this each time it loads the plugin in a window. After
// View > Reload the tabs are still open but this copy knows none of their
// colors, so it asks. In a new window `window.rpc` doesn't exist yet and the
// middleware below starts the listener instead.
exports.onRendererWindow = () => {
  try { listenForColors(); } catch (e) { /* only a tint */ }
};

exports.onRendererUnload = () => {
  if (colorListener) window.rpc.removeListener('windowtint:color', colorListener);
  colorListener = null;
};

function installOsc7Handler(uid, term) {
  try {
    if (!uid || !term || !term.parser || typeof term.parser.registerOscHandler !== 'function') return null;
    return term.parser.registerOscHandler(7, (report) => {
      try {
        window.rpc.emit('windowtint:cwd-change', { uid, report });
      } catch (e) { /* only a tint */ }
      return false; // let other plugins' handlers see the report too
    });
  } catch (e) {
    return null;
  }
}

exports.decorateTerm = (Term, { React }) => {
  return class WindowTintTerm extends React.PureComponent {
    constructor(props) {
      super(props);
      this.osc7Disposable = null;
      this.termComponent = null;
      this.installInterval = null;
      this.installStartedAt = 0;
    }

    tryInstallOsc7 = () => {
      if (this.osc7Disposable || !this.termComponent) return;
      if (this.termComponent.term) {
        this.osc7Disposable = installOsc7Handler(this.props.uid, this.termComponent.term);
        if (this.installInterval) {
          clearInterval(this.installInterval);
          this.installInterval = null;
        }
        return;
      }
      if (!this.installInterval) {
        this.installStartedAt = Date.now();
        this.installInterval = setInterval(() => {
          if (Date.now() - this.installStartedAt > 5000) {
            clearInterval(this.installInterval);
            this.installInterval = null;
            return;
          }
          this.tryInstallOsc7();
        }, 50);
      }
    };

    disposeOsc7 = () => {
      if (this.installInterval) {
        clearInterval(this.installInterval);
        this.installInterval = null;
      }
      if (this.osc7Disposable && typeof this.osc7Disposable.dispose === 'function') {
        this.osc7Disposable.dispose();
      }
      this.osc7Disposable = null;
    };

    onDecorated = (termComponent) => {
      if (this.props.onDecorated) {
        this.props.onDecorated(termComponent);
      }
      this.termComponent = termComponent;
      if (!termComponent) {
        this.disposeOsc7();
        return;
      }
      this.tryInstallOsc7();
    };

    componentDidMount() {
      this.tryInstallOsc7();
    }

    componentWillUnmount() {
      this.disposeOsc7();
      this.termComponent = null;
    }

    render() {
      return React.createElement(Term, Object.assign({}, this.props, { onDecorated: this.onDecorated }));
    }
  };
};

exports.decorateConfig = (config) => {
  const userOpts = readUserConfig(config);
  try { setPalette(userOpts.palette); } catch (e) { /* only a tint */ }

  const badgeCSS = userOpts.showBadge ? `
  .hyper_main::after {
    content: var(--tint-name, '');
    position: absolute;
    top: 6px;
    right: 14px;
    font: 600 10px/1 -apple-system, BlinkMacSystemFont, 'SF Pro Text', sans-serif;
    text-transform: uppercase;
    letter-spacing: 0.1em;
    color: var(--tint-color, transparent);
    opacity: 0.55;
    pointer-events: none;
    z-index: 1000;
  }` : '';

  // Render the border as an inset box-shadow directly on `.hyper_main`. Hyper
  // sets `.hyper_main` to `position: fixed; inset: 0` so it fills the window;
  // we must NOT override `position` here, or the element collapses to its
  // content-height (~2px) and the entire terminal disappears. The badge
  // pseudo-element below stays inside `.hyper_main`'s fixed positioning
  // context, so `position: absolute` on the badge still anchors correctly.
  const glow = userOpts.glow ? 'var(--tint-glow, transparent)' : 'transparent';
  const css = `
  /* hyper-windowtint */
  .hyper_main {
    box-shadow:
      inset 0 0 0 ${userOpts.borderWidth} var(--tint-color, transparent),
      inset 0 0 28px -10px ${glow};
    transition: box-shadow 0.25s ease;
  }
  .hyper_main .tab_tab.tab_active {
    background: linear-gradient(180deg, var(--tint-tab-bg, transparent), transparent);
  }
  ${badgeCSS}
  `;

  return Object.assign({}, config, {
    css: `${config.css || ''}\n${css}`,
  });
};

// There is no `decorateTab` here. Hyper 3.x's Tab component drops most of what
// plugins add to it (`customChildrenBefore`, `style`, `className` and
// `borderColor` were all tried), so outlines on inactive tabs would need
// another way in, such as a DOM observer in the window.

// Redux middleware: repaint when a tab is opened or switched to.
exports.middleware = () => (next) => (action) => {
  const result = next(action);
  try {
    listenForColors();
    if (action.type === 'SESSION_ADD' || action.type === 'SESSION_SET_ACTIVE') {
      paintTab(activeTab());
    } else if (action.type === 'SESSION_PTY_EXIT' || action.type === 'SESSION_USER_EXIT') {
      tabColors.delete(action.uid);
    }
  } catch (e) { /* only a tint: never break the terminal */ }
  return result;
};
