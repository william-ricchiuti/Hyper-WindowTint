# AGENTS.md

This repository is a small Hyper plugin: one file, `index.js`. Hyper loads it
twice, once in its main process and once in every window. The comment at the
top of the file says which half does what.

- Keep it dependency-free, with no build step.
- The oldest engine that loads it is Hyper 3.1's Electron 13 (Chrome 91,
  Node 14). Don't use newer syntax or APIs in `index.js`.
- Don't change the default look or which color a project gets. The first test
  in `tests/colors.test.js` holds colors recorded from 0.3.10: fix the code,
  not the list.
- An error in a hook must never reach Hyper. It is only a tint.
- Run `npm test` before committing. Add a test for every bug you fix.
  `PLUGIN=/path/to/index.js npm test` runs the tests on another version.
- `tests/hyper.js` is a stand-in for Hyper, not Hyper. Before a release, try
  the plugin in the real app: open tabs in a few projects, `cd` between them,
  View > Reload.
- Do not push, tag or publish without William's explicit approval.
