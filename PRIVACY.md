# Privacy

GitHub Board Toolkit runs in your browser and talks only to GitHub.

## What it stores, and where

| Data | Where | Why |
|---|---|---|
| Your GitHub token | `chrome.storage.local`, this browser only | To call the GitHub API. |
| Your GitHub login and name, after you connect | `chrome.storage.local` | To show who is connected without asking GitHub again. |
| Settings (project and its link, statuses, people to watch, points, hidden repositories, names and colours, card colours and rules) | `chrome.storage.local` | To know what to show. |
| Last My cards result | `chrome.storage.session`, cleared when the browser closes | So the popup opens instantly. |
| Whether GitHub rejected the token | `chrome.storage.session` | To show it in the settings. |
| Who set each card or worked on it (with their points), and its tags, per issue | Memory and `chrome.storage.session`, up to 30 minutes, cleared when the browser closes or the settings change | So a board reload draws at once, and GitHub is not asked twice within 2 minutes (10 minutes for My cards with *Who worked on it*), except about a move GitHub has not logged yet. |
| The board's labels, fields, repositories and assignees | Memory, about 10 minutes | To fill the dropdowns in the settings. |
| Which field makes the columns of a board view | Memory, 10 minutes; the last one also in `chrome.storage.session` | *Who worked on it* counts moves between those columns, and My cards uses the last view you opened. *Who set the status* asks for it only when a move looks not logged yet, once per page. |

## What it sends

- To `https://api.github.com/graphql`, with your token: the repository and number of the issues on the board you are viewing, the board you configured, and the board view you are on (to know its columns) with *Who worked on it*, or with *Who set the status* when a move looks not logged yet. With My cards on, the background also asks every 5 minutes for the configured board's cards in your statuses, or with *Who worked on it* for all its open cards, even with no board tab open. Nothing else, and to nowhere else.
- Avatars load from `https://github.com/<login>.png`, the same images GitHub shows, on the board and in the settings.

No analytics, telemetry, cookies or third-party services. Fonts ship inside the extension.

The copy button writes an issue link to your clipboard only when you click it. The extension never reads the clipboard.

## Permissions

| Permission | Why |
|---|---|
| `storage` | Keep the token, the settings and the last My cards result. |
| `alarms` | Refresh the toolbar count every 5 minutes, while My cards is on. |
| `https://api.github.com/*` | Read issue history (status changes, and with *Who worked on it* who commented, assigned, closed, labelled or opened it), project items and the columns of board views. |
| Content script on `github.com/orgs/*/projects/*` and `github.com/users/*/projects/*` | Draw the badges, colours and copy buttons on project pages, nowhere else. |

## Removing your data

Clear the token in the settings, or remove the extension. Removing it deletes everything it stored.
