<p align="center"><img src="assets/icons/icon-128.png" width="80" height="80" alt="GitHub Board Toolkit logo"></p>

<h1 align="center">GitHub Board Toolkit</h1>

<p align="center">A browser extension that makes GitHub project boards easier to read. See who is on each card, colour the cards that matter, copy links in one click, and keep your own cards in the toolbar.</p>

![A project board with the extension on: person badges, card colours and copy buttons](docs/screenshots/board.png)

<sub>Sample board with made-up data.</sub>

## What it does

| | |
|---|---|
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/feature-badges-dark.png"><img src="docs/screenshots/feature-badges-light.png" alt="A card with a person badge" width="180"></picture> | **Who's on it.** Each card shows who is on it: who moved it to your status, or who worked on it most. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/feature-colours-dark.png"><img src="docs/screenshots/feature-colours-light.png" alt="A card with a red border and a P0 tag" width="180"></picture> | **Card colours.** Cards that match your rules get a coloured border and a tag, like *Priority is P0* or *Label is bug*. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/feature-copy-dark.png"><img src="docs/screenshots/feature-copy-light.png" alt="A card with a copy button" width="180"></picture> | **Copy link.** A button next to `repo #123` copies the issue link. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/feature-fix-dark.png"><img src="docs/screenshots/feature-fix-light.png" alt="A card with a green Fix merged chip" width="180"></picture> | **Fix status.** Cards in your QA statuses show whether the pull requests that close the issue are merged, open or closed. Off until you turn it on. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/feature-cards-dark.png"><img src="docs/screenshots/feature-cards-light.png" alt="The toolbar icon with a count, and the My cards list" width="180"></picture> | **My cards.** Your own cards in the toolbar, with a count on the icon. Off until you turn it on. |

Each feature has its own switch in the settings.

## Get started

**Chrome, Dia, Edge, Brave, Arc**

1. Download or clone this repository.
2. Open the extensions page (`chrome://extensions`, `dia://extensions`, `edge://extensions` or `brave://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked**, pick the repository folder, and pin **GitHub Board Toolkit** to the toolbar.

**Firefox:** run `npm install && npm run build`, then load `dist/github-board-toolkit-<version>-firefox.zip` from `about:debugging#/runtime/this-firefox`. Firefox 142 or newer. The settings page asks once for access to github.com.

**Then set it up (one minute):**

1. Click the extension icon to open the settings.
2. Paste a GitHub token. It connects on its own and shows your name and picture. Quick way: `gh auth token | pbcopy`.
3. Paste your **project link** from the browser's address bar and click **Save**.
4. Reload the board.

A classic token needs `repo` and `read:project`; a fine-grained token needs *Issues: read* and organization *Projects: read*.

## Using it

### Who's on it

Pick one of two ways under **Who's on it**:

- **Who set the status** (default): the badge shows who moved the card to one of your statuses, **In progress** by default. It follows the board's Status column, or an issue field such as `QA Status`. Bots are skipped. Hover the badge for the date.
- **Who worked on it**: add the GitHub logins of the people to watch. Each thing they do on the issue earns points: by default 1 for a comment, moving the card between the columns you see, assigning or unassigning someone, or closing or reopening it, and 0 for opening the issue, labels and other fields like Release or Priority, which are often changed in bulk. Whoever has the most points comes first. Two people show as one badge with both names; three or more show as overlapping pictures. Click the badge to see everyone's points.

Moves count when the columns come from the board's Status or from an issue field; a field that exists only in the project keeps no history on GitHub, so moves between its columns cannot be counted.

**Other people's cards** can stay **Visible** (default), be **Faded**, or be **Hidden**: the cards whose badge shows someone else, so you see your own cards and free ones. A button at the bottom left of the board shows them all again for a moment.

### Card colours

Add rules: a label or field, *is* or *is not*, and a value. Free-text fields, like Customer, can match *any value* and show it in the tag: `Customer · Globex`. The first match sets the border.

### My cards

Turn on **My cards** to keep your cards in the toolbar: grouped by status, longest held first, with the same tags as the board. The number on the icon is how many cards you have in your first status, refreshed every 5 minutes. With *Who worked on it*, it lists and counts the open cards you worked on instead (you always count, even if you are not on the watch list). The popup shows the last result at once, then refreshes.

### Fix status

Turn on **Fix status** and pick the statuses to check, for example *Waiting for verification*. Cards in those statuses get a chip from the pull requests GitHub lists as closing the issue (*Development* in the issue's sidebar):

| Closing pull requests | Chip |
|---|---|
| All merged | `Fix merged #431`, green. Another repository shows its name (`core#829`); a branch other than the default shows too (`into release-1.4`). |
| Some merged, some open | `1 of 2 fixes merged`, amber |
| Only open | `Fix PR open #433` (or *draft*), blue |
| Only closed without merging | `Fix PR closed, not merged #391`, grey |
| None | `No linked PR`, dashed. You can turn this one off. |

Hover a chip for each pull request, its branch, merge date and merge commit. A closed attempt is ignored once another pull request is merged or open. Merged is all it says: it never claims an image or test environment holds the fix. The statuses are values of the field set under **Who's on it**.

### All settings

| Section | What you set | Default |
|---|---|---|
| **Connect GitHub** | Your token. Once connected, shows who you are. | none |
| **Your project** | The project link. Under **Advanced**: repositories to leave out of My cards, and an extra filter. | none |
| **Who's on it** | *Who set the status*: the field and statuses. *Who worked on it*: the people to watch, the points for each kind of action, and an option to count the last 7 days double. Other people's cards: visible, faded or hidden. Optional names and colours for people. | on, Who set the status, Status, In progress, Visible |
| **My cards** | Nothing to set. Off: no popup, no number, and the icon opens the settings. | off |
| **Card colours** | Rules, as above. | on, no rules |
| **Copy link** | Nothing to set. | on |
| **Fix status** | The statuses to check, and whether to show *No linked PR*. | off, No linked PR shown |

Most boxes offer a dropdown of what your board uses, so you pick instead of type. Statuses must be values your board has.

<details>
<summary>Screenshots of the settings and the My cards popup</summary>

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/options-dark.png"><img src="docs/screenshots/options-light.png" alt="Settings page" width="480"></picture>
<picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/popup-dark.png"><img src="docs/screenshots/popup-light.png" alt="The My cards popup: your cards with a count per group, longest held first" width="300"></picture>

</details>

## Troubleshooting

A small note in the bottom-right corner of the board tells you when something is off. Click it to open the settings.

| You see | What to do |
|---|---|
| *No GitHub token yet* | Click the note, then paste a token in the settings. |
| *The extension was updated. Reload this page.* or *lost contact with the extension* | Reload the board. This happens after the extension is reloaded or updated, or when it stops answering. |
| *GitHub rejected the token* | The token expired or was revoked. Paste a new one. |
| *Could not reach GitHub* or *GitHub did not answer in time* | Check your connection. The board tries again on its own. |
| *GitHub rate limit reached* | Wait a few minutes. Normal use stays below GitHub's limit of 5,000 requests an hour. My cards with *Who worked on it* on a very large project is the heaviest part; turn it off if this keeps happening. |
| No badges, no note | Reload the board. Check that the extension and the **Who's on it** switch are on. |
| *Who worked on it*: no badge on a card | None of the people you watch earned points on it. Labels and other fields earn none by default; change that under **Points**. |
| *Who worked on it*: a person you expected is missing | Check their GitHub login under **People to watch**. Moving a card counts only between the columns of the view you are on (without a view in the link, the last view you opened, or the board's Status), and only when those columns come from Status or an issue field. |
| *Fix status*: no chip on a card | The card is not in one of the statuses under **Fix status**, or *No linked PR* is turned off and no pull request closes it. A pull request counts only when it is linked to close the issue, for example with `Closes #123` in its description. |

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

**What it reads.** The board script finds the cards on screen and asks GitHub's GraphQL API about them: 10 issues per request, 4 requests at a time, and only the data your settings need.

- *Who set the status*: the latest change of your status field gives the status, and the badge goes to the last person who set it. Changes made by bots, like a board's own "item added" workflow, never get a badge.
- *Who worked on it*: it also reads each issue's last 100 actions of the kinds that earn points (comments, assigning and unassigning, closing and reopening, labels) and who opened it, if that earns points. Moves come from the same field history as the status. Which field makes the columns is asked once per board view and kept for 10 minutes; My cards uses the last view you opened.
- *Fix status*: the pull requests that close each issue (up to 10) come with the same requests, so it adds none.
- With the **Who's on it** switch off, none of this is asked. With badges, card colours and Fix status all off, the board asks nothing at all.

**How it saves requests.** It draws what it already knows at once, then refreshes. Answers are reused for 2 minutes and kept until the browser closes, for up to 30 minutes, so a reload draws straight away. A hidden board tab asks for nothing until you come back to it. The settings dropdowns read the board once and keep it for 10 minutes.

**How it stays correct.** A card that changes on screen (moved or edited) is asked again at once, and once more 5 seconds later. GitHub sometimes returns an issue's history empty inside a larger request; those issues are asked again on their own, so no card is skipped. A call that fails or takes over 30 seconds is tried once more.

**My cards** asks for the cards in your statuses and keeps the ones you set. With *Who worked on it*, it reads every open card on the board (up to 500) and keeps the ones you worked on, reusing answers for 10 minutes; on a large project that is the heaviest part of the extension. It refreshes every 5 minutes, and not at all when switched off, which is the default.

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
