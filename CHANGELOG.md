# 1.0.0 (2026-12-03)

### Features

- **Owner badges** on project boards: who set each card's status, on its own line under the issue number, in that person's colour. Hover for the date. Refreshes every minute.
- **Highlights**: an orange border and a `Customer · name` tag when the Customer field is set, a red border and a `P0` tag for P0 issues, on the board and in the popup. GitHub's duplicate Customer and P0 chips are hidden while the extension runs.
- **Copy link** button beside `repo #123` on every card.
- **QA basket** popup: a count per status and the cards you hold, longest held first, with a red dot after 3 days and an `OPEN` or `CLOSED` tag. Opens instantly from the last result, then refreshes in place.
- **Icon number**: how many cards you hold in the first status, refreshed every 5 minutes.
- **Settings page** in plain language: connect with a token, organization and board number (or paste the board link), hidden repositories as chips, statuses as chips, names and colours as rows with a live preview, and a switch plus colour for each highlight. Field names sit under Advanced.
- Light and dark theme, bundled Geist fonts, reduced motion respected.
- Chromium and Firefox builds from one manifest.
- Unit tests, ESLint and Mozilla's `web-ext lint` in CI; release on a `v*` tag.

### Notes

- GitHub can return an empty timeline for an issue inside a large query, with no error. Queries hold 10 issues and an empty answer is asked again on its own, so no card is skipped.
