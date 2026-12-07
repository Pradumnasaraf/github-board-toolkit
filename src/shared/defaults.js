// Single source of truth for settings defaults. Loaded by the background script
// (importScripts on Chromium, the scripts list on Firefox) and by the settings page.
// eslint-disable-next-line no-unused-vars
const QGT_DEFAULTS = Object.freeze({
  // Feature switches: person badges, card colours, the copy button. My cards works either way.
  badgesOn: true,
  coloursOn: true,
  copyOn: true,
  // "Status" is the board's own Status column. An issue field name (for example "QA Status") works too.
  field: "Status",
  statuses: "In progress",
  // Set on first use in the settings: organization/board number, for example "acme/7".
  project: "",
  // Repositories My cards ignores, plus any extra filter in the board's own syntax.
  hiddenRepos: "",
  basketExtra: "",
  // One "login = Name #colour" per line (colour optional). Logins not listed keep their login and get a colour from the palette.
  names: "",
  // Card highlights: issues with the Customer field set, and critical priority.
  // customerLabel is an optional extra signal; empty means the field alone decides.
  customerField: "Customer",
  customerLabel: "",
  priorityField: "Priority",
  criticalPriority: "P0",
  customerOn: true,
  criticalOn: true,
  // Your own highlights: [{ target, op, value, text, color }]. target is "Label" or a field name, op is "is" or "not".
  highlights: [],
  customerColor: "#f97316",
  criticalColor: "#dc2626",
  staleDays: 3,
});
