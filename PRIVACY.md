# Privacy

GitHub Board Toolkit runs in your browser and talks only to GitHub.

## What it stores, and where

| Data | Where | Why |
|---|---|---|
| Your GitHub token | `chrome.storage.local`, this browser only | To call the GitHub API. |
| Settings (board, statuses, hidden repositories, names and colours, card colours and rules) | `chrome.storage.local` | To know what to show. |
| Last My cards result | `chrome.storage.session`, cleared when the browser closes | So the popup opens instantly. |
| Who set each card, per issue | Memory, about 2 minutes | To avoid asking GitHub twice. |
| The board's labels, fields, repositories and assignees | Memory, about 10 minutes | To fill the dropdowns in the settings. |

## What it sends

- To `https://api.github.com/graphql`, with your token: the repository and number of the issues on the board you are viewing, and the board you configured. Nothing else, and to nowhere else.
- Avatars load from `https://github.com/<login>.png`, the same images GitHub shows.

No analytics, telemetry, cookies or third-party services. Fonts ship inside the extension.

The copy button writes an issue link to your clipboard only when you click it. The extension never reads the clipboard.

## Permissions

| Permission | Why |
|---|---|
| `storage` | Keep the token, the settings and the last My cards result. |
| `alarms` | Refresh the toolbar count every 5 minutes, while My cards is on. |
| `https://api.github.com/*` | Read issue history and project items. |
| Content script on `github.com/orgs/*/projects/*` and `github.com/users/*/projects/*` | Draw the badges, colours and copy buttons on project pages, nowhere else. |

## Removing your data

Clear the token in the settings, or remove the extension. Removing it deletes everything it stored.
