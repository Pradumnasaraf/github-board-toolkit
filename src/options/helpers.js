// Small pure helpers for the settings page, kept apart so the tests can load them without a page.
/* eslint-disable no-unused-vars */

// A project link, a board view link, or "owner/number". The kind (orgs or users) is kept when the
// text says it, so "Open it" goes to the right place.
function parseProjectLink(text) {
  const t = String(text || "").trim();
  const link = t.match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/(orgs|users)\/([A-Za-z0-9-]+)\/projects\/(\d+)(?:[/?#]|$)/i);
  if (link) return { kind: link[1].toLowerCase(), owner: link[2], number: Number(link[3]) };
  const short = t.match(/^@?([A-Za-z0-9-]+)\s*\/\s*(\d+)$/);
  if (short) return { kind: "", owner: short[1], number: Number(short[2]) };
  return null;
}

// The link to show for a saved project. Saved settings only hold "owner/number"; most boards belong
// to an organization, so that is the guess unless the link was saved too.
function projectLink(project, savedUrl = "") {
  const p = parseProjectLink(project);
  if (!p) return "";
  const saved = parseProjectLink(savedUrl);
  const kind = saved && saved.owner.toLowerCase() === p.owner.toLowerCase() && saved.number === p.number && saved.kind ? saved.kind : "orgs";
  return `https://github.com/${kind}/${p.owner}/projects/${p.number}`;
}

// Pasted text that is clearly a GitHub token, so it can be checked without a click.
function looksLikeToken(text) {
  return /^(?:ghp_|gho_|ghu_|github_pat_)[A-Za-z0-9_]{20,}$/.test(String(text || "").trim());
}

// A typed value matched against the board's own choices: the board's spelling when it is one of
// them, null when it is not. With no choices known (board not loaded), anything typed is kept.
function matchChoice(value, choices) {
  const v = String(value || "").trim();
  if (!v) return null;
  if (!Array.isArray(choices) || !choices.length) return v;
  return choices.find((c) => c.toLowerCase() === v.toLowerCase()) ?? null;
}
