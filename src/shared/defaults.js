// Single source of truth for settings defaults. Loaded by the background script
// (importScripts on Chromium, the scripts list on Firefox) and by the settings page.
// eslint-disable-next-line no-unused-vars
const QGT_DEFAULTS = Object.freeze({
  // Feature switches: person badges, My cards (the toolbar list and number), card colours, the copy button.
  // My cards is off until turned on: it reads the board in the background every 5 minutes.
  badgesOn: true,
  cardsOn: false,
  coloursOn: true,
  copyOn: true,
  // "Status" is the board's own Status column. An issue field name (for example "QA Status") works too.
  field: "Status",
  statuses: "In progress",
  // Set on first use in the settings: organization/project number, for example "acme/7".
  project: "",
  // The project link as pasted, so "Open it" knows an organization project from a user's. Optional.
  projectUrl: "",
  // Repositories My cards ignores, plus any extra filter in the board's own syntax.
  hiddenRepos: "",
  basketExtra: "",
  // One "login = Name #colour" per line (colour optional). Logins not listed keep their login and get a colour from the palette.
  names: "",
  // Card colour rules, first match colours the border: [{ target, op, value, text, color }].
  // target is "Label" or a field name; op is "is", "not", "starts" (starts with) or "any" (has any value).
  highlights: [],
  staleDays: 3,
  // What a person badge shows: "field" (Who set the status: who set the field to one of the
  // statuses) or "activity" (Who worked on it: which watched people did most on the issue).
  track: "field",
  // Who worked on it only: the GitHub logins to watch, comma separated. Others never get a badge.
  watch: "",
  // Who worked on it only: points per kind of action, 0 (ignore), 1 (normal) or 2 (important).
  // move: moving the card between the columns of the board view. fields: any other field (like
  // Release or Priority), often changed in bulk, so ignored by default, like labels.
  activityWeights: Object.freeze({ comments: 1, move: 1, assign: 1, close: 1, open: 0, labels: 0, fields: 0 }),
  // Who worked on it only: work from the last 7 days counts double.
  activityRecent: false,
  // Cards someone else is on (their badge shows another person): "show", "fade" or "hide".
  // Only on the board, and only on screen; the board has a button to show them all again.
  others: "show",
  // Fix in image: on cards in these statuses, shows whether the image to test already holds the fix.
  // Off until set up, since every team builds its images differently.
  imagesOn: false,
  imageStatuses: "",
  // One row per image: [{ name, kind, repo, workflow, job, branch, fromRepo, fromWorkflow, fromJob }].
  // kind "branch": the newest run of workflow on branch whose job succeeded built the image.
  // kind "pr": the job ran on the closing pull request's latest commit.
  // fromRepo, fromWorkflow, fromJob (optional): the image takes code from another repository, as the
  // newest package that job published before the image was built (for example an enterprise build
  // that pulls the open source snapshot).
  images: [],
});

// Settings saved before Card colours became rules-only kept fixed Customer and P0 colours.
// They turn into the first rules, in the old order (P0 border first). Only stored keys count, so a
// fresh install gets no rules. The settings page saves the result and removes the old keys.
const QGT_LEGACY_KEYS = ["customerOn", "criticalOn", "customerField", "customerLabel", "priorityField", "criticalPriority", "customerColor", "criticalColor"];
// eslint-disable-next-line no-unused-vars
function qgtLegacyRules(s) {
  if (!QGT_LEGACY_KEYS.some((k) => s[k] !== undefined)) return [];
  const pick = (k, d) => (typeof s[k] === "string" ? s[k].trim() : d);
  const out = [];
  const priority = pick("priorityField", "Priority");
  const p0 = pick("criticalPriority", "P0");
  if (s.criticalOn !== false && priority && p0) out.push({ target: priority, op: "starts", value: p0, text: p0, color: s.criticalColor || "#dc2626" });
  const customer = pick("customerField", "Customer");
  const label = pick("customerLabel", "");
  const color = s.customerColor || "#f97316";
  if (s.customerOn !== false && customer) out.push({ target: customer, op: "any", value: "", text: "Customer", color });
  if (s.customerOn !== false && label) out.push({ target: "Label", op: "is", value: label, text: "Customer", color });
  return out;
}
