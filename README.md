# GitHub Board Toolkit

A browser extension that makes any GitHub project board easier to read: see who is on each card, colour the cards that matter, copy links in one click, and keep your own cards one click away.

![A project board with the extension on: person badges, card colours and copy buttons](docs/screenshots/board.png)

<sub>Sample board with made-up data.</sub>

## Features

Each feature has its own switch in the settings. My cards is off until you turn it on; the rest are on.

### On the board

- **Who's on it.** A badge on each card shows who is on it, in one of two ways:
  - *Who set the status*: who moved it to one of your statuses. It follows the board's Status column, or an issue field such as `QA Status`. Bots are skipped. Hover the badge for the date.
  - *Who worked on it*: which of the people you watch worked on the issue, with points. Each thing they do earns points: by default 1 for a comment, moving the card between the columns you see, assigning or unassigning someone, or closing or reopening it, and 0 for opening the issue, labels and other fields like Release or Priority, which are often changed in bulk. Whoever has the most points comes first. Moves count when the columns come from the board's Status or from an issue field; a field that exists only in the project keeps no history on GitHub, so moves between its columns cannot be counted. Two people show as one badge with both names; three or more show as overlapping pictures, with every name on hover. Click the badge to see everyone's points and what they did.
- **Card colours.** Your rules give matching cards a coloured border and a tag, for example *Priority is P0* or *Label is bug*. Free-text fields, like Customer, can show the card's value in the tag: `Customer · Globex`.
- **Copy link.** A button after `repo #123` copies the issue link.

### In the toolbar

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/popup-dark.png"><img align="right" src="docs/screenshots/popup-light.png" alt="The My cards popup: your cards with a count per group, longest held first" width="300"></picture>

- **My cards.** Off by default; turn it on in the settings. The cards you hold, grouped by status, longest held first, with the same tags as the board. With *Who worked on it*, the open cards you worked on (you are always counted, even if you are not on the watch list).
- **A number on the icon.** How many cards you have in your first status (with *Who worked on it*, how many open cards you worked on), refreshed every 5 minutes.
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
3. Add your **organization** and **project number** (or paste the project link) and click **Save**.
4. Reload the board.

Badges follow the board's **Status** column and **In progress** by default. To use an issue field instead, such as `QA Status`, pick it under **Who's on it**.

To see who worked on each card instead, pick **Who worked on it** under **Who's on it** and add the GitHub logins of the people to watch. Change the points there if you like, then **Save** and reload the board.

To keep your own cards in the toolbar, turn on **My cards**.

## Settings

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/options-dark.png"><img src="docs/screenshots/options-light.png" alt="Settings page"></picture>

| Section | What you set | Default |
|---|---|---|
| **Connect GitHub** | Your token. | none |
| **Your project** | Organization and project number. Under **Advanced**: repositories to leave out of My cards, and an extra filter. | none |
| **Who's on it** | *Who set the status*: the field and statuses that put a badge on a card. *Who worked on it*: the people to watch and the points for each kind of action (ignore, normal or important), plus an option to count the last 7 days double. The columns come from the board view you are on. Optional names and colours for people. | on, Who set the status, Status, In progress. Points: comments, moving, assigning and closing 1; opening, labels and other fields 0 |
| **My cards** | Nothing to set. Off: no popup, no number, and the icon opens the settings. | off |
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
| *GitHub rate limit reached* | Wait a few minutes. Normal use stays below GitHub's limit of 5,000 requests an hour. My cards with *Who worked on it* on a very large project is the heaviest part; turn it off if this keeps happening. |
| No badges, no note | Reload the board. Check the extension and the **Who's on it** switch are on. |
| *Who worked on it*: no badge on a card | None of the people you watch earned points on it. Labels and other fields earn none by default; change that under **Points**. |
| *Who worked on it*: a person you expected is missing | Check their GitHub login under **People to watch**. Moving a card counts only between the columns of the view you are on (without a view in the link, the last view you opened, or the board's Status), and only when those columns come from Status or an issue field. |

## Updating

1. Get the new version:
   - **Cloned with git:** run `git pull` in the folder.
   - **Downloaded:** download the new release from the [Releases page](../../releases) and unzip it **over the same folder** you loaded before.
   - **Firefox:** build or download the new `-firefox.zip` and load it again from `about:debugging#/runtime/this-firefox`.
2. Open the extensions page and click the reload icon on the **GitHub Board Toolkit** card.
3. Reload any open board tabs. Until then they show *The extension was updated. Reload this page.*

Your token and settings stay, as long as you load the extension from the same folder. Loading it from a new folder makes the browser treat it as a new extension, with empty settings.

What changed in each version is in [CHANGELOG.md](CHANGELOG.md).

## How it works

1. The board script finds the cards on screen.
2. It draws what it already knows at once, then asks GitHub's GraphQL API for fresh answers: 10 issues per request, 4 requests at a time, only the data your settings need. Answers are reused for 2 minutes and kept until the browser closes, for up to 30 minutes, so a reload draws straight away. The latest change of your status field gives the status; the badge goes to the last person who set that status. Changes made by bots, like a board's own "item added" workflow, never get a badge. With *Who worked on it*, the request also asks for each issue's last 100 actions of the kinds that earn points (comments, assigning and unassigning, closing and reopening, labels) and who opened it, if that earns points. Moves come from the same field history as the status. Then it adds up each watched person's points. Which field makes the columns is asked once per board view and kept for 10 minutes; My cards uses the last view you opened. With the **Who's on it** switch off, none of this is asked.
3. GitHub sometimes returns an issue's history empty inside a larger request. Empty answers are asked again on their own, so no card is skipped.
4. A hidden board tab asks GitHub for nothing until you come back to it, even when GitHub redraws the board in the background. With badges and card colours both off, the board asks nothing at all.
5. My cards asks the board for the cards in your statuses and keeps the ones you set. With *Who worked on it*, it reads every open card on the board (up to 500) and keeps the ones you worked on, reusing answers for 10 minutes; on a large project that is the heaviest part of the extension. It refreshes every 5 minutes, and not at all when switched off, which is the default.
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
