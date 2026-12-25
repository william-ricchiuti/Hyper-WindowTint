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
function readUserConfig(config) {
  const u = (config && config.windowTint) || {};
  const palette = Array.isArray(u.palette)
    ? u.palette.filter((item) => (
      item &&
      typeof item.name === 'string' &&
      item.name.trim().length > 0 &&
      typeof item.hex === 'string' &&
      /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(item.hex)
    ))
    : DEFAULT_PALETTE;
  return {
    palette: palette.length ? palette : DEFAULT_PALETTE,
    borderWidth: typeof u.borderWidth === 'string' ? u.borderWidth : '3px',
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
      tabs: new Map(), // session uid → { project }
      windows: new Set(),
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
  Array.from(tabs.keys()).forEach((uid) => { if (!open.has(uid)) tabs.delete(uid); });
}

// cwd → resolved project root (walk up to .git, else cwd itself). Cached so
// repeat sessions in the same tree don't redo the fs walk.
const projectRootCache = new Map();
const projectRootPromises = new Map();

async function resolveProjectRootAsync(cwd) {
  if (!cwd) return cwd;
  if (projectRootCache.has(cwd)) return projectRootCache.get(cwd);
  if (projectRootPromises.has(cwd)) return projectRootPromises.get(cwd);

  const promise = (async () => {
    let root = cwd;
    let cacheKey = cwd;
    try {
      const path = require('path');
      const fs = require('fs');
      let dir = cwd;
      try {
        dir = await fs.promises.realpath(cwd);
        cacheKey = dir;
      } catch (e) {
        // Fall back to the provided cwd if realpath fails.
      }
      if (projectRootCache.has(cacheKey)) {
        const cachedRoot = projectRootCache.get(cacheKey);
        projectRootCache.set(cwd, cachedRoot);
        return cachedRoot;
      }

      const os = require('os');
      const home = (typeof os.homedir === 'function' ? os.homedir() : null) || process.env.HOME || null;
      const stop = home ? home.replace(/\/+$/, '') : null;
      let prev = null;
      while (dir && dir !== prev) {
        try {
          await fs.promises.access(path.join(dir, '.git'));
          root = dir;
          break;
        } catch (e) { /* keep walking */ }
        if (stop && dir === stop) break;
        prev = dir;
        dir = path.dirname(dir);
      }
    } catch (e) {
      // If require or fs access fails, fall back to the raw cwd.
    }

    projectRootCache.set(cwd, root);
    projectRootCache.set(cacheKey, root);
    return root;
  })();

  projectRootPromises.set(cwd, promise);
  try {
    return await promise;
  } finally {
    projectRootPromises.delete(cwd);
  }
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
// the same color back. Only when every color has been handed out does a new
// project take one from a project with no open tab.
function slotForProject(project) {
  const { palette, slots, tabs } = mainState();
  if (slots.has(project)) return slots.get(project);

  let used = new Set(slots.values());
  if (used.size < palette.length) {
    slots.set(project, pickSlot(project, used, palette));
    return slots.get(project);
  }

  forgetClosedTabs();
  const open = new Set(Array.from(tabs.values(), (tab) => tab.project));
  used = new Set();
  slots.forEach((slot, other) => { if (open.has(other)) used.add(slot); });
  const picked = pickSlot(project, used, palette);
  slots.forEach((slot, other) => {
    if (slot === picked && !open.has(other)) slots.delete(other);
  });
  slots.set(project, picked);
  return picked;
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

async function tintTab(uid, cwd) {
  const { tabs } = mainState();
  const tab = tabs.get(uid) || {};
  tabs.set(uid, tab);
  tab.project = (await resolveProjectRootAsync(cwd)) || null;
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
  projects.forEach(slotForProject);
  setImmediate(() => {
    try { openWindows().forEach(sendAllColors); } catch (e) { /* only a tint */ }
  });
}

exports.decorateSessionOptions = (options) => {
  if (options && options.uid) tintTab(options.uid, options.cwd).catch(() => {});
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
        if (payload && payload.uid && payload.cwd) tintTab(payload.uid, payload.cwd).catch(() => {});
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
      Object.keys(listeners).forEach((event) => win.rpc.removeListener(event, listeners[event]));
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

function parseOsc7Cwd(value) {
  if (!value || typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'file:') return null;
    let pathname = decodeURIComponent(url.pathname || '');
    // Guard `process`: with Electron contextIsolation the renderer may not
    // have a `process` global. Without the guard this throws a ReferenceError
    // and we silently fail to update on cwd change.
    const isWin32 =
      typeof process !== 'undefined' && process && process.platform === 'win32';
    if (isWin32 && /^\/[a-zA-Z]:\//.test(pathname)) {
      pathname = pathname.slice(1);
    }
    return pathname || null;
  } catch (e) {
    return null;
  }
}

function sendCwdChange(uid, cwd) {
  if (
    !uid ||
    !cwd ||
    typeof window === 'undefined' ||
    !window.rpc ||
    typeof window.rpc.emit !== 'function'
  ) {
    return;
  }
  try {
    window.rpc.emit('windowtint:cwd-change', { uid, cwd });
  } catch (e) { /* swallow */ }
}

function installOsc7Handler(uid, term) {
  try {
    if (!uid || !term || !term.parser || typeof term.parser.registerOscHandler !== 'function') return null;
    return term.parser.registerOscHandler(7, (value) => {
      const cwd = parseOsc7Cwd(value);
      if (cwd) sendCwdChange(uid, cwd);
      return true;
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
  const borderWidth = userOpts.borderWidth || '3px';
  const glow = userOpts.glow ? 'var(--tint-glow, transparent)' : 'transparent';
  const css = `
  /* hyper-windowtint */
  .hyper_main {
    box-shadow:
      inset 0 0 0 ${borderWidth} var(--tint-color, transparent),
      inset 0 0 28px -10px ${glow};
    transition: box-shadow 0.25s ease;
  }
  .hyper_main .tabs_title,
  .hyper_main .tabs_borderShim {
    border-top-color: var(--tint-color, transparent) !important;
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
