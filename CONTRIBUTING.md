# Contributing

## Setup

```bash
nvm use
npm install
```

Load the repository folder as an unpacked extension (`chrome://extensions`, Developer mode, **Load unpacked**). After a change, click the reload icon on the extension card, then reload the board.

## Checks

`npm run check` must pass before a merge. CI runs the same command.

- `npm run lint`: ESLint over `src/`, `scripts/` and `test/`.
- `npm test`: unit tests with Node's built-in runner. They load the real extension scripts into a sandbox with a fake browser and a fake GitHub, so no network or token is needed.
- `npm run lint:ext`: builds `dist/firefox` and runs Mozilla's `web-ext lint` on it, warnings count as errors.
- `npm run build`: checks every file the manifest points at, then writes `dist/chrome`, `dist/firefox` and both zips.

## Rules for the code

- **The token never reaches a page.** Only the service worker calls GitHub. It answers only messages whose sender is this extension.
- **No HTML from strings.** Build nodes and set `textContent`. ESLint rejects `innerHTML`.
- **Values from the page go into GraphQL as variables**, never into the query text.
- **One manifest.** Edit `manifest.json` only. `scripts/build.mjs` derives the Firefox manifest.
- **One place for defaults.** `src/shared/defaults.js`.
- **Keep permissions minimal.** A new permission needs a line in `PRIVACY.md` saying why.
- **Respect the user's settings for motion and theme.** New UI uses the tokens in `src/shared/theme.css`, works in light and dark, and keeps animations short.

## Screenshots

The README images live in `docs/screenshots/`. `board.png` is rendered from `board-replica.html`, a copy of a project board with made-up data that uses the extension's real stylesheet, so the screenshots never show private repositories. Open it in a browser at 1460 px wide to retake the image.

The settings and popup images are the real pages with made-up sample data (Sam, Alex, `acme-labs/7`, Globex) instead of a real board and token, at 675 px wide and 2x scale, once in light and once in dark. Replace the connected avatar with a plain circle: a made-up login can belong to a real GitHub user. The `feature-*.png` images are the four drawings cropped from those settings screenshots.

## Icons

`assets/icons/icon.svg` is the source. Export it at 16, 32, 48 and 128 px to `assets/icons/icon-<size>.png` with any SVG renderer.

## Commit messages

Use [Conventional Commits](https://www.conventionalcommits.org/). The commit type decides the next version:

| Commit | Release |
|---|---|
| `fix: badge missing on table rows` | patch, 1.2.0 to 1.2.1 |
| `feat: search in the popup` | minor, 1.2.0 to 1.3.0 |
| `feat!: new settings format` or a `BREAKING CHANGE:` footer | major, 1.2.0 to 2.0.0 |
| `docs:`, `chore:`, `test:`, `ci:`, `refactor:`, `style:` | no release on their own |

When a pull request is squashed, its title becomes the commit message, so the title must follow the same format.

## Releasing

Releases are automatic. Every push to `main` runs the **Release** workflow, which:

1. reads the commits since the last tag and works out the next version (or stops, if none of them is `fix` or `feat`);
2. bumps `version` in `manifest.json`, `package.json` and `package-lock.json`, prepends the notes to `CHANGELOG.md`, commits that as `chore(release): x.y.z` and tags `vx.y.z`;
3. runs `npm run check`;
4. publishes a GitHub release with the generated notes and both zips attached.

It runs with the built-in `GITHUB_TOKEN`, so nothing needs setting up. If `main` is ever protected (required pull requests or a ruleset), the built-in token cannot push the release commit; then add a `PA_TOKEN` secret (a token with contents: write) and the workflow uses it automatically.
