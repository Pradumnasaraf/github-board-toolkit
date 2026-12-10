# Security

## Reporting

Report a security problem privately with **Report a vulnerability** on the repository's Security tab. Please do not open a public issue for it.

## Design

- The token is read only by the service worker. Content scripts and pages never see it.
- The service worker answers only messages sent by this extension.
- Issue references and the board view taken from the page are checked, then reach GraphQL as typed variables, never as query text.
- GitHub data is rendered with `textContent`. `innerHTML` is banned by the lint config.
- No remote code, no `eval`, the default Manifest V3 content security policy.
- Permissions are limited to `storage`, `alarms` and `https://api.github.com/*`.
- GitHub Actions are pinned to commit SHAs, and Dependabot keeps them and the dev tooling current.
