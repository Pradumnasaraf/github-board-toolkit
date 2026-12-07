// Single source of truth for settings defaults. Loaded by the background script
// (importScripts on Chromium, the scripts list on Firefox) and by the settings page.
// eslint-disable-next-line no-unused-vars
const QGT_DEFAULTS = Object.freeze({
  field: "QA Status",
  statuses: "In progress, Waiting for clarification",
  // Organization/board number. Anyone can change it in the settings.
  project: "kestra-io/15",
  // Repositories the basket ignores, plus any extra filter in the board's own syntax.
  hiddenRepos: "",
  basketExtra: "",
  // One "login = Name #colour" per line (colour optional). Logins not listed keep their login and get a colour from the palette.
  names: "",
  // Card highlights: issues with the Customer field set, and critical priority.
  // customerLabel also counts as a customer issue, for cards where the field was not filled in.
  customerField: "Customer",
  customerLabel: "kind/customer-request",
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
