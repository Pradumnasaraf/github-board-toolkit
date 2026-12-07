# GitHub Board Toolkit

A browser extension that makes a GitHub project board easier to read. See who holds each card, colour the cards that matter, copy issue links in one click, and keep your own cards one click away in the toolbar.

![A project board with the extension on: owner badges, card colours, and copy buttons](docs/screenshots/board.png)

<sub>Sample board with made-up data.</sub>

## Features

### On the board

- **Who's on it.** Under each issue number, a badge in that person's colour shows who moved the card to its current status (for example In progress). It follows the board's own Status column, or an issue field such as `QA Status`. Hover it to see the exact date. Each feature on the board has its own switch in the settings.
- **Card colours.** Rules built from your board's own labels and fields give cards a coloured border and a tag. Labels and fields with fixed choices take a value from a list, for example *Priority is P0: Critical* or *Label is not kind/internal*. Free-text fields, like Customer, match any value or one you type, and *Show value* adds the card's value to the tag, like `Customer · Globex`. The first matching rule colours the border; every match adds its tag. A field value shown as a tag hides GitHub's own chip for it, so nothing shows twice.
- **Copy link.** A small copy button right after `repo #123` copies the issue URL and shows a short "Copied" message. It does not open the card or start a drag.

### In the toolbar

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/popup-dark.png"><img align="right" src="docs/screenshots/popup-light.png" alt="The My cards popup: counts per status, then your cards, longest held first" width="300"></picture>

- **My cards.** Click the icon to see every card you hold, grouped by status, the ones you have held longest first.
- **At a glance.** How long you have held each card, a red dot after 3 days, `OPEN` or `CLOSED`, and the same tags as the board.
- **A number on the icon.** How many cards you have In progress, refreshed every 5 minutes.
- **Instant.** The popup shows the last result straight away, then refreshes in place.

<br clear="right">

## Install

### Chrome, Dia, Edge, Brave, Arc

1. Download or clone this repository.
2. Open the extensions page (`chrome://extensions`, `dia://extensions`, `edge://extensions` or `brave://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and pick the repository folder.
4. Pin **GitHub Board Toolkit** to the toolbar.

### Firefox

Run `npm install && npm run build`, then load `dist/qa-github-toolkit-<version>-firefox.zip` from `about:debugging#/runtime/this-firefox`. Firefox 142 or newer. The settings page asks once for access to github.com.

## Set up (one minute)

1. Click the extension icon, then **Open settings**.
2. Paste a GitHub token and click **Connect**. The quickest way to get one is `gh auth token | pbcopy` in a terminal. A classic token with `repo` and `read:project`, or a fine-grained token with *Issues: read* and organization *Projects: read*, also works.
3. Add your **organization** and **board number** (or paste the board link) and click **Save**.
4. Reload your project board.

Badges follow the board's **Status** column and **In progress** by default. If your team tracks work in an issue field instead (for example `QA Status`), pick it under **Who's on it**.

## Settings

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/options-dark.png"><img src="docs/screenshots/options-light.png" alt="Settings page"></picture>

| Section | What you set | Default |
|---|---|---|
| **Connect GitHub** | Your token. **Connect** checks it and saves it. | none |
| **Your board** | Organization and board number. Paste the board link into either box to fill both. Under **Advanced**, repositories to leave out of My cards. | none, set on first use |
| **Who's on it** | A switch for person badges. The field and statuses that put a badge on a card: the board's own `Status` column or an issue field. The first status drives the number on the icon. Below, optional names and colours: everyone gets their GitHub first name and an automatic colour; pick a login to change it. My cards uses the same field and statuses, even with badges off. | on, Status, In progress |
| **Card colours** | A switch, then your rules: a label or field, *is* or *is not* and a value from its choices, or, for a free-text field, *has any value* or *is* and a typed value. A tag text, *Show value* for free-text fields, and a colour. The first matching rule colours the border. | on, no rules |
| **Copy link** | A switch for the copy button. | on |

Repositories to leave out and an extra filter in the board's own syntax are under **Advanced** in **Your board**.

Boxes for field names, statuses, priorities, labels, repositories, logins and your own rules offer a dropdown of what your board uses, so you pick names instead of typing them. You can still type anything.

## Troubleshooting

A small note in the bottom-right corner of the board tells you when something is off. Click it to open the settings.

| You see | What to do |
|---|---|
| *No GitHub token yet* | Open settings, paste a token, click **Connect**. |
| *The extension was updated. Reload this page.* | Reload the board. This happens after the extension itself is reloaded. |
| *GitHub rejected the token* | The token expired or was revoked. Paste a new one. |
| *GitHub rate limit reached* | Wait a few minutes. Normal use stays far below GitHub's limit of 5,000 requests an hour. |
| No badges, no note | Reload the board. If that does not help, check the extension is on in the extensions page. |

## Updating

Pull the latest code (`git pull`), then click the reload icon on the extension card and reload the board. Your settings stay.

## How it works

1. The board script finds the cards on screen and their issue links.
2. The background script asks GitHub's GraphQL API for each issue's history, its fields and labels: 10 issues per request, 4 requests at a time, cached for 2 minutes. The latest change of the status field (the board's Status column or an issue field) tells who set it and when.
3. GitHub sometimes returns an issue's history empty inside a larger request, without an error. Any empty answer is asked again on its own before it is trusted, so no card is skipped.
4. For My cards, it asks the board for the items in your statuses, keeps the ones you set, and refreshes every 5 minutes for the icon number.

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
