# AGENTS.md

Guidance for coding agents (Claude Code, Copilot, Cursor and others) working in this repository.

## What this is

A Manifest V3 browser extension that makes any GitHub project board easier to read: who is on each card, card colours, a copy button, and your own cards in the toolbar. Nothing in it is tied to one team or board. Plain HTML, CSS and JavaScript, no build step, no runtime dependencies. Node is only used for linting, tests and packaging.

| Path | Role |
|---|---|
| `manifest.json` | The only manifest. `scripts/build.mjs` generates the Firefox one. |
| `src/background/service-worker.js` | Every GitHub GraphQL call, caching, My cards, the toolbar number. |
| `src/content/board-badges.{js,css}` | Person badges, card colours, copy buttons on board cards. |
| `src/popup/` | The My cards popup. |
| `src/options/` | The settings page. |
| `src/shared/defaults.js` | All default settings. Loaded by every part. |
| `src/shared/theme.css` | Colours, fonts, light and dark tokens. |
| `test/` | Unit tests. `test/helpers/sandbox.mjs` runs the real scripts in a VM with a fake browser and a fake GitHub. |
| `docs/screenshots/` | README images. `board-replica.html` is a fake board with made-up data. |

## Commands

```bash
nvm use          # Node 26 LTS
npm install
npm test         # unit tests only
npm run check    # lint, tests, Mozilla web-ext lint on the Firefox build, both zips
npm run build    # dist/chrome, dist/firefox and the zips
```

`npm run check` must pass before every commit. To try a change, load the repo folder with **Load unpacked**, click reload on the extension card, then reload the board.

## Code rules

- The token is read only by the service worker. Content scripts and pages never see it. The service worker answers only messages whose `sender.id` is this extension.
- Values taken from the page go into GraphQL as typed variables, never into the query text.
- Never use `innerHTML`; build nodes and set `textContent`. ESLint enforces this.
- Every script starts with `const api = browser ?? chrome` style detection so it runs on Chromium and Firefox.
- New settings get a default in `src/shared/defaults.js`, a control in `src/options/`, and a test.
- Keep permissions to `storage`, `alarms` and `https://api.github.com/*`. A new permission needs a line in `PRIVACY.md`.
- GitHub can return an issue's timeline empty inside a large aliased query without an error. Keep batches at 10 and keep the retry of empty answers in `fetchChanges`.
- Keep GitHub calls low: ask only for the fields the settings need, cache answers, let callers that arrive together share one request, and ask nothing from a hidden board tab.
- GitHub re-renders board cards. Content-script changes must survive that: re-check classes and nodes on every scan, never assume they persist.
- UI must work in light and dark mode and respect reduced motion. Use the tokens in `theme.css`.
- Plain, short wording in the UI and docs. No em or en dashes anywhere.

## Commits and releases

- Use Conventional Commits. The type sets the next version: `fix:` patch, `feat:` minor, `feat!:` or `BREAKING CHANGE:` major. `docs:`, `chore:`, `test:`, `ci:`, `refactor:`, `style:` do not release.
- Releases are automatic on push to `main` (`.github/workflows/release.yml`). Never edit `version` in `manifest.json` or `package.json`, and never edit `CHANGELOG.md` entries by hand; the workflow does it.
- Do not add AI attribution (co-author trailers or "Generated with" lines) to commits or PRs.

## This repository is public

- Never commit organization-specific data: private repository names, teammates' GitHub logins, customer names, board numbers or real board screenshots. Defaults stay generic and empty; each user sets their board in the settings.
- Tests and docs use made-up data (`acme-labs`, Sam, Alex, Globex, Initech, Umbrella).
- New README screenshots come from `docs/screenshots/board-replica.html` or from the popup and settings pages with stubbed sample data, never from a real board.

## Before you finish

1. `npm run check` passes.
2. For UI changes: checked in light and dark mode, and screenshots in `docs/screenshots/` updated if the change is visible there.
3. README, PRIVACY.md and CONTRIBUTING.md still match what the code does.
