# GitHub Board Toolkit

A browser extension that makes any GitHub project board easier to read: see who is on each card, colour the cards that matter, copy links in one click, and keep your own cards one click away.

![A project board with the extension on: person badges, card colours and copy buttons](docs/screenshots/board.png)

<sub>Sample board with made-up data.</sub>

## Features

Each feature has its own switch in the settings.

### On the board

- **Who's on it.** A badge on each card shows who moved it to one of your statuses. It follows the board's Status column, or an issue field such as `QA Status`. Hover it for the date.
- **Card colours.** Your rules give matching cards a coloured border and a tag, for example *Priority is P0* or *Label is bug*. Free-text fields, like Customer, can show the card's value in the tag: `Customer · Globex`.
- **Copy link.** A button after `repo #123` copies the issue link.

### In the toolbar

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/popup-dark.png"><img align="right" src="docs/screenshots/popup-light.png" alt="The My cards popup: counts per status, then your cards, longest held first" width="300"></picture>

- **My cards.** The cards you hold, grouped by status, longest held first, with the same tags as the board.
- **A number on the icon.** How many cards you have in your first status, refreshed every 5 minutes.
- **Instant.** The popup shows the last result at once, then refreshes.

<br clear="right">

## Install

### Chrome, Dia, Edge, Brave, Arc

1. Download or clone this repository.
2. Open the extensions page (`chrome://extensions`, `dia://extensions`, `edge://extensions` or `brave://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and pick the repository folder.
4. Pin **GitHub Board Toolkit** to the toolbar.

### Firefox

Run `npm install && npm run build`, then load `dist/github-board-toolkit-<version>-firefox.zip` from `about:debugging#/runtime/this-firefox`. Firefox 142 or newer. The settings page asks once for access to github.com.

## Set up (one minute)

1. Click the extension icon, then the settings button.
2. Paste a GitHub token and click **Connect**. Quick way: `gh auth token | pbcopy`. A classic token with `repo` and `read:project`, or a fine-grained token with *Issues: read* and organization *Projects: read*, also works.
3. Add your **organization** and **board number** (or paste the board link) and click **Save**.
4. Reload the board.

Badges follow the board's **Status** column and **In progress** by default. To use an issue field instead, such as `QA Status`, pick it under **Who's on it**.

## Settings

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/options-dark.png"><img src="docs/screenshots/options-light.png" alt="Settings page"></picture>

| Section | What you set | Default |
|---|---|---|
| **Connect GitHub** | Your token. | none |
| **Your board** | Organization and board number. Under **Advanced**: repositories to leave out of My cards, and an extra filter. | none |
| **Who's on it** | The field and statuses that put a badge on a card. Optional names and colours for people. | on, Status, In progress |
| **My cards** | Nothing to set. Off: no popup, no number, and the icon opens the settings. | on |
| **Card colours** | Rules: a label or field, *is* or *is not*, and a value. Free-text fields can match *any value* and show it in the tag. The first match sets the border. | on, no rules |
| **Copy link** | Nothing to set. | on |

Most boxes offer a dropdown of what your board uses, so you pick instead of type.

## Troubleshooting

A small note in the bottom-right corner of the board tells you when something is off. Click it to open the settings.

| You see | What to do |
|---|---|
| *No GitHub token yet* | Open settings, paste a token, click **Connect**. |
| *The extension was updated. Reload this page.* | Reload the board. This happens after the extension itself is reloaded. |
| *GitHub rejected the token* | The token expired or was revoked. Paste a new one. |
| *GitHub rate limit reached* | Wait a few minutes. Normal use stays far below GitHub's limit of 5,000 requests an hour. |
| No badges, no note | Reload the board. Check the extension and the **Who's on it** switch are on. |

## Updating

Pull the latest code (`git pull`), then click the reload icon on the extension card and reload the board. Your settings stay.

## How it works

1. The board script finds the cards on screen.
2. It draws what it already knows at once, then asks GitHub's GraphQL API for fresh answers: 10 issues per request, 4 requests at a time, only the data your settings need. Answers are reused for 2 minutes and kept until the browser closes, for up to 30 minutes, so a reload draws straight away. The latest change of your status field tells who set it and when.
3. GitHub sometimes returns an issue's history empty inside a larger request. Empty answers are asked again on their own, so no card is skipped.
4. A hidden board tab asks GitHub for nothing until you come back to it. With badges and card colours both off, the board asks nothing at all.
5. My cards asks the board for the cards in your statuses and keeps the ones you set. It refreshes every 5 minutes, and not at all when switched off.
6. The settings dropdowns read the board once and keep it for 10 minutes.

## Privacy

The token stays in your browser and goes only to `api.github.com`. No analytics, no third-party services, fonts ship with the extension. Details in [PRIVACY.md](PRIVACY.md) and [SECURITY.md](SECURITY.md).

## Project layout

```
manifest.json                   single source manifest; the Firefox one is generated at build time
src/
  background/service-worker.js  every GitHub call, caching, My cards and the icon number
  content/board-badges.{js,css} badges, card colours and copy buttons on the board
  popup/                        the My cards popup
  options/                      the settings page
  shared/defaults.js            default settings, used everywhere
  shared/theme.css              colours, fonts, light and dark theme
assets/
  fonts/                        Geist and Geist Mono (SIL OFL)
  icons/icon.svg                icon source; the PNG sizes are exported from it
test/                           unit tests (Node's built-in runner)
scripts/build.mjs               builds dist/chrome, dist/firefox and their zips
docs/screenshots/               images used in this README
.github/                        CI, automatic releases, Dependabot, issue and PR templates
```

## Development

```bash
nvm use            # Node 26 (LTS)
npm install        # dev tools only; the extension has no runtime dependencies
npm run check      # lint, tests, Mozilla's extension checker, then both zips
```

After a change, reload the extension and the board. See [CONTRIBUTING.md](CONTRIBUTING.md) for the code rules and the tests.

## Contributing

Commits follow [Conventional Commits](https://www.conventionalcommits.org/), and releases are automatic: a `fix:` on `main` ships a patch, a `feat:` a minor version, with the changelog and the Chrome and Firefox zips attached to the GitHub release. Details in [CONTRIBUTING.md](CONTRIBUTING.md). Please follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE). Fonts under the SIL Open Font License (`assets/fonts/OFL.txt`). Not affiliated with GitHub.
