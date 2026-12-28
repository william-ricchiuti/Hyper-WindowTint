# hyper-windowtint

Colors every Hyper window by the project folder its active tab is in.

A project is the nearest folder with a `.git`, looking upward from the tab's folder but no higher than your home folder. Without one, the folder itself counts as the project. Each project gets a color from a 12-color palette, and all its tabs and windows share it.

The plugin paints, in the active project's color:

- a thin border around the window
- a subtle gradient on the active tab's background
- the color's name in the top-right corner (off by default, turn it on with `showBadge: true`)

The color belongs to the window, not to each tab. Switching to a tab in another project recolors the whole window.

There are sibling plugins for [Ghostty](https://github.com/william-ricchiuti/Ghostty-Window-Tint) and [WezTerm](https://github.com/william-ricchiuti/Wezterm-Window-Tint).

## Screenshot

![Four Hyper windows, each in a different project folder, with the plugin giving each its own colored border](https://raw.githubusercontent.com/william-ricchiuti/Hyper-WindowTint/main/docs/demo-hero.png)

## Install

Needs Hyper 3.1.0 or later.

### From npm (recommended)

```
hyper i hyper-windowtint
```

This adds the plugin to `~/.hyper.js` and installs it. Restart Hyper afterward.

If you prefer to edit `~/.hyper.js` by hand:

```js
module.exports = {
  config: {
    // ...your existing config
  },
  plugins: ['hyper-windowtint'],
};
```

To make the color change when you `cd`, most shells need [a few more lines](#changing-color-when-you-cd).

Restart Hyper after an update too. Until then, open windows run the old half of the plugin.

The Hyper 4 pre-releases keep their config in `~/.config/Hyper/hyper.json`, with the same option names. This plugin has not been run in Hyper 4.

### Local dev

Put this folder at `~/.hyper_plugins/local/hyper-windowtint` and add `localPlugins: ['hyper-windowtint']` to `~/.hyper.js`, next to `plugins`. Restart Hyper after changing `index.js`.

## Changing color when you `cd`

A tab gets its color when it opens. To change it when you `cd`, the shell has to report its folder with an escape sequence called OSC 7. In Hyper, fish 4.0 and later and [oh-my-zsh](https://ohmyz.sh) do that by themselves. Older fish versions, Starship, Powerlevel10k and the zsh setup that comes with macOS do not.

For the others, add the lines below. If you have an older version of this snippet, replace it: these lines also handle folder names with characters like `%` and `#`.

They were run in zsh 5.9, bash 5.2 and fish 3.7 on Linux. The bash 3.2 that comes with macOS was not tested.

### zsh

Add to `~/.zshrc`:

```zsh
_osc7_cwd() {
  emulate -L zsh -o extendedglob -o no_multibyte
  local LC_ALL=C
  printf '\e]7;file://%s%s\e\\' "${HOST:-localhost}" \
    "${PWD//(#m)[^A-Za-z0-9\/._~-]/%${(l:2::0:)$(( [##16] #MATCH ))}}"
}
autoload -Uz add-zsh-hook
add-zsh-hook chpwd _osc7_cwd
add-zsh-hook precmd _osc7_cwd
```

### bash

Add to the end of `~/.bashrc` (on a Mac: `~/.bash_profile`):

```bash
_osc7_cwd() {
  local status=$? LC_ALL=C i c out=
  for (( i = 0; i < ${#PWD}; i++ )); do
    c=${PWD:i:1}
    case $c in
      [a-zA-Z0-9/._~-]) out+=$c ;;
      *) printf -v c '%d' "'$c"; printf -v c '%%%02X' $(( c & 255 )); out+=$c ;;
    esac
  done
  printf '\e]7;file://%s%s\e\\' "${HOSTNAME:-localhost}" "$out"
  return $status
}
if [[ ${PROMPT_COMMAND[*]} != *_osc7_cwd* ]]; then
  PROMPT_COMMAND="_osc7_cwd${PROMPT_COMMAND:+; $PROMPT_COMMAND}"
fi
```

It keeps your own `PROMPT_COMMAND` and the last exit code.

### fish before 4.0

Add to `~/.config/fish/config.fish`:

```fish
if status is-interactive
    function _osc7_cwd --on-event fish_prompt
        printf '\e]7;file://%s%s\e\\' $hostname (string escape --style=url -- $PWD)
    end
end
```

## Settings

All options live under `config.windowTint` in `~/.hyper.js`. Changes apply when you save the file.

```js
module.exports = {
  config: {
    windowTint: {
      borderWidth: '3px',      // a CSS length, or a number of pixels; 0 for no border
      showBadge: false,        // show the color's name in the top-right corner
      glow: true,              // soft inner glow along the window border
      palette: [               // optional, replaces the default palette
        { name: 'red',   hex: '#ef4444' },
        { name: 'green', hex: '#22c55e' },
        { name: 'blue',  hex: '#3b82f6' },
      ],
    },
  },
  plugins: ['hyper-windowtint'],
};
```

A palette color has 3, 6 or 8 hex digits. Without a `name`, the badge shows the hex. Entries without a usable color are skipped with a console warning, and if none are left, the default palette is used. A `borderWidth` that isn't a length falls back to `3px`.

## How colors are picked

- The first project's color comes from its path. Each next project gets the unused color whose hue is farthest from the ones in use. Start Hyper, open the same projects in the same order, and the first 12 get the same colors as last time.
- Colors are kept while Hyper runs and forgotten when you quit. In another order, projects can get other colors.
- A project keeps its color after its last tab closes. Once every color has been handed out, a new project takes the one that no open tab has used for the longest time.
- With more open projects than colors (12 by default), colors repeat.
- A folder reached through a symlink counts as the folder it points to.
- Changing `palette` hands out new colors.

## Known limitations

- **ssh.** If the remote shell reports its folder, every folder on that computer counts as its own project, because the plugin can't look for `.git` there. If it doesn't, the color stays as it was.
- **Similar colors.** Some colors look nearly the same to color-blind people. In a simulation: sky and fuchsia, amber and lime, and indigo and violet with deuteranopia; indigo, violet and fuchsia with protanopia. Turn on `showBadge` to see the name, or set your own `palette`.
- **The badge is faint.** Its contrast on black is between 2.7:1 and 4.5:1. It can overlap the last tab's close icon, or the window buttons on Windows and Linux.
- **Hyper 4 profiles.** The plugin has one palette at a time. If your profiles set different ones, the one Hyper read last wins.

## How it works

Hyper loads the plugin twice, once in its main process and once in every window.

- **The main process** picks the colors, because only it sees your config and all windows. When a tab opens or its shell reports a folder, it looks for the project in the background and sends the window a color.
- **Each window** paints what it is told, by setting CSS variables such as `--tint-color`. It listens for OSC 7 in each tab and passes the reports on. Until a new tab's color arrives, the window keeps the one it has.

## Tests

```
npm test
```

Nothing to install. The tests use a stand-in for Hyper (`tests/hyper.js`), not a real Hyper window. They also run the snippets above in the shells you have.

## Roadmap

1. **Per-tab outlines for inactive tabs**, each in its own project's color.
2. **Optional color labels**, so helper scripts can find matching windows.
3. **Admin/sudo override**: red for elevated shells.
4. **Palette generator** for any number of colors that are easy to tell apart.

## License

MIT
