// Background script (service worker on Chromium, event page on Firefox).
// It runs every GitHub GraphQL call so the token never reaches a page, and keeps
// the toolbar count of the user's cards (My cards) up to date.
const api = typeof browser !== "undefined" && browser.runtime ? browser : chrome;

const GRAPHQL_URL = "https://api.github.com/graphql";
const CARD_TTL_MS = 2 * 60 * 1000; // after this a card is asked again
const CARD_KEEP_MS = 30 * 60 * 1000; // until this an old answer can still be drawn while a fresh one loads
// My cards in "Who worked on it" reads every open card, so it reuses answers for longer.
const ACTIVITY_BASKET_TTL_MS = 10 * 60 * 1000;
const BASKET_TTL_MS = 60 * 1000;
const BATCH = 10;
const CONCURRENCY = 4;
const SUGGEST_TTL_MS = 10 * 60 * 1000;
const MAX_ITEMS = 500;
const ALARM = "refresh-basket";
const ALARM_MINUTES = 5;
// A GitHub call that takes longer than this is stopped and tried once more, so a board never waits forever.
const CALL_TIMEOUT_MS = 30 * 1000;
const RETRY_DELAY_MS = 1000;
// Cards that changed on screen are asked again at once, at most this many per board scan (one batch).
const MAX_FRESH = 10;

// Defaults live in src/shared/defaults.js. Firefox loads it through the manifest's scripts list.
if (typeof importScripts === "function") importScripts("../shared/defaults.js");
/* global QGT_DEFAULTS, QGT_LEGACY_KEYS, qgtLegacyRules */
const DEFAULTS = QGT_DEFAULTS;

// In-memory caches, all cleared when the settings change. A service worker can be stopped at any
// time, which only costs a refetch. The running promises let callers that arrive at the same time
// share one set of requests.
// Card answers are also copied to session storage (cleared when the browser closes), so a board
// reload can draw at once even after the worker was stopped.
const cardCache = new Map(); // "owner/repo#n" -> { ts, status, login, name, at, tags }
let cardCacheLoaded = false;
let cardSaveTimer = null;
let basketCache = null; // { ts, data }
let basketRun = null;
let suggestCache = null; // { ts, data }
let suggestRun = null;
let viewerLogin = null;
// Bumped on every settings change, so an answer that was already on its way is not cached.
let generation = 0;

function parseList(raw) {
  return String(raw || "").split(",").map((s) => s.trim()).filter(Boolean);
}

// "login = Name #colour" per line -> { login (lower case): { name, color } }. The colour is optional.
function parseNames(raw) {
  const out = {};
  for (const line of String(raw || "").split("\n")) {
    const m = line.match(/^\s*@?([A-Za-z0-9-]+)\s*[=:]\s*(.*?)\s*(#[0-9a-fA-F]{3,8})?\s*$/);
    if (m && (m[2] || m[3])) out[m[1].toLowerCase()] = { name: m[2] || m[1], color: m[3] || null };
  }
  return out;
}

// Card colour rules from the settings: { target, op, value, text, color, showValue }.
// target is "Label" or a field name. op: "is", "not", "any" (has any value), or "starts" (starts with),
// which only rules converted from the old P0 setting use. showValue adds the card's field value to
// the tag ("Customer · Globex"); it defaults to on for "any".
const RULE_OPS = ["is", "not", "starts", "any"];
function parseRules(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const target = typeof r.target === "string" ? r.target.trim() : "";
    const value = typeof r.value === "string" ? r.value.trim() : "";
    const op = RULE_OPS.includes(r.op) ? r.op : "is";
    if (!target || (op !== "any" && !value)) continue;
    const color = /^#[0-9a-fA-F]{6}$/.test(r.color) ? r.color : "#0ea5e9";
    const isLabel = target.toLowerCase() === "label";
    const fallback = op === "any" ? (isLabel ? "Labelled" : target) : op === "not" ? `Not ${value}` : value;
    const text = (typeof r.text === "string" ? r.text.trim() : "") || fallback;
    const showValue = !isLabel && (typeof r.showValue === "boolean" ? r.showValue : op === "any");
    out.push({ target: isLabel ? "label" : "field", field: isLabel ? "" : target, op, value: op === "any" ? "" : value, text, color, showValue });
  }
  return out;
}

// The basket filter: hidden repositories plus the extra filter. Installs from before the
// hidden-repositories setting kept one raw filter string, which still works until they save again.
function basketFilter(s) {
  if (s.hiddenRepos === undefined && s.basketFilter !== undefined) return String(s.basketFilter).trim();
  const repos = parseList(s.hiddenRepos ?? DEFAULTS.hiddenRepos);
  const extra = String(s.basketExtra ?? DEFAULTS.basketExtra).trim();
  return [repos.length ? `-repo:${repos.join(",")}` : "", extra].filter(Boolean).join(" ");
}

// Watched logins for activity mode, lower case, without a leading @.
function parseLogins(raw) {
  return [...new Set(parseList(raw).map((l) => l.replace(/^@/, "").toLowerCase()).filter((l) => /^[a-z0-9-]+$/.test(l)))];
}

async function getSettings() {
  const s = await api.storage.local.get(["token", "field", "statuses", "project", "basketFilter", "hiddenRepos", "basketExtra", "names", "highlights", "badgesOn", "cardsOn", "coloursOn", "copyOn", "track", "watch", "activityWeights", "activityRecent", "others", "account", "fixOn", "fixStatuses", "fixNoPr", ...QGT_LEGACY_KEYS]);
  const [owner, number] = String(s.project || DEFAULTS.project).split("/");
  const fixStatuses = parseList(s.fixStatuses ?? DEFAULTS.fixStatuses);
  return {
    token: (s.token || "").trim(),
    field: (s.field || DEFAULTS.field).trim(),
    statuses: parseList(s.statuses ?? DEFAULTS.statuses),
    owner,
    number: parseInt(number, 10),
    basketFilter: basketFilter(s),
    names: parseNames(s.names ?? DEFAULTS.names),
    // Card colours off means no rules, on the board and in My cards. Old fixed Customer and P0
    // settings come first until the settings page saves them as rules.
    rules: (s.coloursOn ?? DEFAULTS.coloursOn) ? parseRules([...qgtLegacyRules(s), ...(Array.isArray(s.highlights) ? s.highlights : DEFAULTS.highlights)]) : [],
    // "Who worked on it" reads what the watched people did. "Who set the status" reads none of it.
    track: s.track === "activity" ? "activity" : "field",
    watch: s.track === "activity" ? parseLogins(s.watch ?? DEFAULTS.watch) : [],
    weights: parseWeights(s.activityWeights),
    recent: (s.activityRecent ?? DEFAULTS.activityRecent) === true,
    features: {
      badges: s.badgesOn ?? DEFAULTS.badgesOn,
      cards: s.cardsOn ?? DEFAULTS.cardsOn,
      copy: s.copyOn ?? DEFAULTS.copyOn,
      // On only once there are statuses to show it in.
      fix: Boolean((s.fixOn ?? DEFAULTS.fixOn) && fixStatuses.length),
    },
    fixStatuses,
    fixNoPr: (s.fixNoPr ?? DEFAULTS.fixNoPr) === true,
    others: ["fade", "hide"].includes(s.others) ? s.others : DEFAULTS.others,
    // Who is connected, saved by the settings page, so the board can tell your cards from others'.
    account: typeof s.account?.login === "string" ? s.account.login : "",
  };
}

// One POST with a time limit that covers the whole answer. Network errors, time-outs, unreadable
// answers and GitHub's own short outages (502, 503, 504) are tried once more after a second.
async function post(token, query, variables) {
  for (let attempt = 0; ; attempt++) {
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = ctrl && setTimeout(() => ctrl.abort(), CALL_TIMEOUT_MS);
    try {
      const res = await fetch(GRAPHQL_URL, {
        method: "POST",
        headers: { Authorization: `bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ query, variables }),
        ...(ctrl ? { signal: ctrl.signal } : {}),
      });
      if ([502, 503, 504].includes(res.status)) throw Object.assign(new Error(`GitHub API responded with HTTP ${res.status}.`), { retry: true });
      let json = null;
      if (res.ok) {
        try {
          json = await res.json();
        } catch (e) {
          if (e.name === "AbortError") throw e;
          throw Object.assign(new Error("GitHub sent an answer that could not be read.", { cause: e }), { retry: true });
        }
      }
      return { status: res.status, ok: res.ok, headers: res.headers, json };
    } catch (e) {
      if (attempt === 0 && (e.retry || e.name === "AbortError" || e.name === "TypeError")) {
        await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
        continue;
      }
      if (e.name === "AbortError") throw new Error("GitHub did not answer in time. Try again in a moment.", { cause: e });
      if (e.name === "TypeError") throw new Error("Could not reach GitHub. Check your connection.", { cause: e });
      throw e;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

async function graphql(token, query, variables = {}) {
  const res = await post(token, query, variables);
  if (res.status === 401) {
    // The settings page shows it on the connected card while this token is the one saved. Only the
    // token's last characters are kept, to tell it apart from a newer one.
    api.storage.session?.set({ tokenRejected: token.slice(-6) });
    throw new Error("GitHub rejected the token (401). Replace it in the extension settings.");
  }
  if (res.status === 403 || res.status === 429) throw new Error("GitHub rate limit reached. Try again in a few minutes.");
  if (!res.ok) throw new Error(`GitHub API responded with HTTP ${res.status}.`);
  const json = res.json || {};
  if (json.errors && !json.data) throw new Error(json.errors.map((e) => e.message).join("; "));
  return json.data || {};
}

// --- Who set each card's status --------------------------------------------------------------

const LABELS = "labels(first: 30) { nodes { name } }";
const FIELD_VALUES = `issueFieldValues(first: 30) { nodes {
  ... on IssueFieldSingleSelectValue { name field { ... on IssueFieldSingleSelect { name } } }
  ... on IssueFieldTextValue { value field { ... on IssueFieldText { name } } }
} }`;
const TIMELINE = `timelineItems(last: 100, itemTypes: [ISSUE_FIELD_CHANGED_EVENT, ISSUE_FIELD_ADDED_EVENT, PROJECT_V2_ITEM_STATUS_CHANGED_EVENT]) { nodes {
  ... on ProjectV2ItemStatusChangedEvent { createdAt status actor { __typename login ... on User { name } } project { number owner { ... on Organization { login } ... on User { login } } } }
  ... on IssueFieldChangedEvent { createdAt newValue actor { __typename login ... on User { name } } issueField { ... on IssueFieldSingleSelect { name } } }
  ... on IssueFieldAddedEvent { createdAt value actor { __typename login ... on User { name } } issueField { ... on IssueFieldSingleSelect { name } } }
} }`;

// "Who worked on it" mode. Each kind of action is worth points, set in the settings: 0 (ignore),
// 1 (normal) or 2 (important). A person's points add up; whoever has most comes first, and nobody
// with 0 points shows. With "recent counts more", work from the last 7 days counts double.
// "move" is moving the card between the columns of the board view (see columnsOf); "fields" is any
// other field, like Release or Priority. Mentions of the issue from elsewhere never count.
const ACTIVITY_TYPES = {
  IssueComment: ["ISSUE_COMMENT", "commented", "comments"],
  AssignedEvent: ["ASSIGNED_EVENT", "assigned someone", "assign"],
  UnassignedEvent: ["UNASSIGNED_EVENT", "unassigned someone", "assign"],
  ClosedEvent: ["CLOSED_EVENT", "closed it", "close"],
  ReopenedEvent: ["REOPENED_EVENT", "reopened it", "close"],
  LabeledEvent: ["LABELED_EVENT", "added a label", "labels"],
  UnlabeledEvent: ["UNLABELED_EVENT", "removed a label", "labels"],
};
const WEIGHT_KEYS = ["comments", "move", "assign", "close", "open", "labels", "fields"];
const RECENT_MS = 7 * 24 * 60 * 60 * 1000;
const ACTIVITY_LAST = 100;
const OPENER = "opener: author { login ... on User { name } } openedAt: createdAt";

// The stored weights, each 0, 1 or 2; anything else falls back to the default.
function parseWeights(raw) {
  const out = {};
  for (const k of WEIGHT_KEYS) {
    const v = raw && typeof raw === "object" ? raw[k] : undefined;
    out[k] = [0, 1, 2].includes(v) ? v : DEFAULTS.activityWeights[k];
  }
  return out;
}

// Only the event types worth points are asked for. Field changes come from TIMELINE, always asked.
function activityQuery(weights) {
  const types = Object.entries(ACTIVITY_TYPES).filter(([, [, , kind]]) => weights[kind] > 0);
  const parts = weights.open > 0 ? [OPENER] : [];
  if (types.length) {
    parts.push(`activity: timelineItems(last: ${ACTIVITY_LAST}, itemTypes: [${types.map(([, [t]]) => t).join(", ")}]) { totalCount nodes {
  __typename
${types.map(([t]) => `  ... on ${t} { createdAt ${t === "IssueComment" ? "author" : "actor"} { login ... on User { name } } }`).join("\n")}
} }`);
  }
  return parts.join("\n");
}

// Labels and field values are asked for only when a rule reads them, activity only when people are watched.
// The pull requests that close the issue, for Fix status. Closed ones are asked for too, so a card
// can say its only pull request was closed without merging.
const CLOSING_PRS = "closedByPullRequestsReferences(first: 10, includeClosedPrs: true) { nodes { number state isDraft mergedAt baseRefName mergeCommit { oid } repository { nameWithOwner defaultBranchRef { name } } } }";

// Labels and field values are asked for only when a rule reads them, activity only when people are
// watched, closing pull requests only when Fix status is on.
function issueFields(rules = [], watch = [], weights = DEFAULTS.activityWeights, fix = false) {
  return [rules.some((r) => r.target === "label") && LABELS, rules.some((r) => r.target === "field") && FIELD_VALUES, fix && CLOSING_PRS, TIMELINE, watch.length && activityQuery(weights)].filter(Boolean).join("\n");
}

// Whether a timeline event changed the followed field: an issue field with that name, or the board's
// own Status column on this board when the setting is "Status".
function isTracked(n, settings) {
  const field = String(settings.field || "").toLowerCase();
  if (n?.issueField) return n.issueField.name?.toLowerCase() === field;
  if (n?.project) return field === "status" && n.project.number === settings.number && String(n.project.owner?.login || "").toLowerCase() === String(settings.owner || "").toLowerCase();
  return false;
}

// The watched people who worked on the issue, most points first, then whoever acted last. Each has
// their points, how many of each kind of action they did, and their latest action, so the board can
// explain the order. settings.columns says what the columns are: { owner, number, field }.
function participants(issue, settings, now = Date.now()) {
  const watch = settings.watch || [];
  if (!watch.length) return [];
  const weights = settings.weights || DEFAULTS.activityWeights;
  const cols = settings.columns || settings;
  const people = new Map();
  const note = (who, at, what, kind) => {
    const login = String(who?.login || "").toLowerCase();
    if (!watch.includes(login) || !at || !(weights[kind] > 0)) return;
    if (!people.has(login)) people.set(login, { login: who.login, name: String(who.name || "").trim().split(/\s+/)[0] || null, points: 0, did: {}, at: "", what: "" });
    const p = people.get(login);
    p.did[kind] = (p.did[kind] || 0) + 1;
    p.points += weights[kind] * (settings.recent && now - Date.parse(at) < RECENT_MS ? 2 : 1);
    if (at > p.at) Object.assign(p, { at, what });
  };
  note(issue?.opener, issue?.openedAt, "opened it", "open");
  for (const n of issue?.timelineItems?.nodes || []) {
    const name = n?.issueField?.name || (n?.project ? "Status" : "");
    if (!name) continue;
    if (isTracked(n, cols)) note(n.actor, n.createdAt, `moved it to ${n.newValue ?? n.value ?? n.status}`, "move");
    else note(n.actor, n.createdAt, `changed ${name}`, "fields");
  }
  for (const n of issue?.activity?.nodes || []) {
    const [, what, kind] = ACTIVITY_TYPES[n?.__typename] || [];
    if (what) note(n.author || n.actor, n.createdAt, what, kind);
  }
  return [...people.values()].sort((a, b) => b.points - a.points || (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

// Owner, repository and number come from page links, so they go in as GraphQL variables, never into the query text.
function batchQuery(keys, fields = issueFields()) {
  const defs = [];
  const parts = [];
  const variables = {};
  keys.forEach((k, i) => {
    const [, owner, repo, num] = k.match(/^([^/]+)\/([^#]+)#(\d+)$/);
    defs.push(`$o${i}: String!, $r${i}: String!, $n${i}: Int!`);
    parts.push(`i${i}: repository(owner: $o${i}, name: $r${i}) { issue(number: $n${i}) { ${fields} } }`);
    Object.assign(variables, { [`o${i}`]: owner, [`r${i}`]: repo, [`n${i}`]: Number(num) });
  });
  return { query: `query(${defs.join(", ")}) { ${parts.join("\n")} }`, variables };
}

// The latest change of the tracked field. Two kinds of events count:
// - an issue field (like "QA Status") changed or set, when its name matches the setting;
// - the board's own Status column changed, when the setting is "Status" and the event is on this board.
function latestChange(nodes, settings) {
  const events = (nodes || []).filter((n) => isTracked(n, settings));
  // Mixed event types are not guaranteed to come back in time order, so sort them.
  events.sort((x, y) => String(x.createdAt).localeCompare(String(y.createdAt)));
  const value = (e) => e.newValue ?? e.value ?? e.status ?? null;
  const last = events[events.length - 1];
  if (!last) return { status: null };
  // The status is the latest change, whoever made it. The badge goes to the last person (not a bot,
  // like a board's own "item added" workflow) who set that same value. Only bots: no badge.
  const status = value(last);
  // Only the latest run of changes to this value counts: someone who set it before it moved away
  // and back is not the one who has it now.
  let by = null;
  for (let i = events.length - 1; i >= 0 && value(events[i]) === status; i--) {
    if (events[i].actor?.__typename !== "Bot") {
      by = events[i];
      break;
    }
  }
  if (!by) return { status, login: null };
  // The first word of the GitHub profile name, for people the settings do not name.
  const name = String(by.actor?.name || "").trim().split(/\s+/)[0] || null;
  return { status, login: by.actor?.login ?? "ghost", name, at: by.createdAt };
}

// Who set the status, plus a { text, color, value? } tag for each card colour rule that matches,
// in the order of the settings. value is the field value a tag stands for.
function summarize(issue, settings, key = "") {
  const values = issue?.issueFieldValues?.nodes || [];
  const fieldValue = (name) => {
    const v = values.find((x) => x?.field?.name?.toLowerCase() === name.toLowerCase());
    return v ? String(v.name ?? v.value ?? "").trim() : "";
  };
  const labels = (issue?.labels?.nodes || []).map((l) => l.name.toLowerCase());
  const tags = [];
  for (const r of settings.rules || []) {
    const v = r.value.toLowerCase();
    let hit;
    let shown = ""; // the field value a tag stands for, so the board can hide GitHub's own chip for it
    if (r.target === "label") {
      hit = r.op === "any" ? labels.length > 0 : r.op === "starts" ? labels.some((l) => l.startsWith(v)) : labels.includes(v);
    } else {
      const fv = fieldValue(r.field);
      const low = fv.toLowerCase();
      hit = r.op === "any" ? fv !== "" : r.op === "starts" ? fv !== "" && low.startsWith(v) : low === v;
      if (hit && r.op !== "not") shown = fv;
    }
    // "is not" also matches an empty field or a missing label, like GitHub's -field:value filter.
    if (r.op === "not") hit = !hit;
    if (!hit) continue;
    const text = r.showValue && shown ? `${r.text} · ${shown}` : r.text;
    // Two rules with the same tag and colour (a Customer field and a customer label) show once,
    // in the first one's place, keeping the card's value if either rule shows it.
    const same = tags.find((t) => t.color === r.color && t.text.split(" · ")[0] === r.text);
    if (same) {
      if (text !== r.text && same.text === r.text) Object.assign(same, { text, value: shown });
      continue;
    }
    tags.push({ text, color: r.color, ...(shown ? { value: shown } : {}) });
  }
  const fix = settings.features?.fix && Array.isArray(issue?.closedByPullRequestsReferences?.nodes) ? { fix: fixChip(issue.closedByPullRequestsReferences.nodes, String(key).split("#")[0]) } : {};
  if (settings.track === "activity") {
    // Only the newest activity is read. When an issue has more, older comments are not counted.
    const activity = issue?.activity;
    const partial = Boolean(activity && activity.totalCount > (activity.nodes || []).length);
    // Fix status picks cards by the followed field's value, so this mode keeps it too.
    const status = settings.features?.fix ? latestChange(issue?.timelineItems?.nodes, settings).status : null;
    return { people: participants(issue, settings), ...(partial ? { partial } : {}), ...(status ? { status } : {}), tags, ...fix };
  }
  return { ...latestChange(issue?.timelineItems?.nodes, settings), tags, ...fix };
}

// --- Fix status: the state of the pull requests that close the issue ---------------------------
// Only what GitHub states: merged, open, draft or closed without merging, and where. It never says
// which image or build holds the fix. kind: merged, partial (some merged, some open), open, closed
// or none (no closing pull request).

const FIX_REFS_SHOWN = 3;

function fixChip(nodes, issueRepo = "") {
  const prs = (nodes || []).filter((p) => p?.repository?.nameWithOwner && Number.isInteger(p.number)).map((p) => ({
    repo: p.repository.nameWithOwner,
    number: p.number,
    state: p.state,
    draft: p.isDraft === true,
    base: String(p.baseRefName || ""),
    main: String(p.repository.defaultBranchRef?.name || ""),
    mergedAt: String(p.mergedAt || ""),
    merge: String(p.mergeCommit?.oid || ""),
  }));
  // Another repository shows its name: core#829, or the full name when the owner differs too.
  const ref = (p) => {
    if (p.repo.toLowerCase() === issueRepo.toLowerCase()) return `#${p.number}`;
    const [owner, name] = p.repo.split("/");
    return owner.toLowerCase() === issueRepo.split("/")[0].toLowerCase() ? `${name}#${p.number}` : `${p.repo}#${p.number}`;
  };
  const refs = (list) => list.slice(0, FIX_REFS_SHOWN).map(ref).join(", ") + (list.length > FIX_REFS_SHOWN ? ` +${list.length - FIX_REFS_SHOWN}` : "");
  const line = (p) => {
    const into = p.base ? ` into ${p.base}` : "";
    if (p.state === "MERGED") return `${p.repo}#${p.number}: merged${into}${p.mergedAt ? ` on ${p.mergedAt.slice(0, 10)}` : ""}${p.merge ? `, commit ${p.merge.slice(0, 7)}` : ""}`;
    if (p.state === "OPEN") return `${p.repo}#${p.number}: ${p.draft ? "draft" : "open"}${into}`;
    return `${p.repo}#${p.number}: closed without merging`;
  };
  const merged = prs.filter((p) => p.state === "MERGED");
  const open = prs.filter((p) => p.state === "OPEN");
  // A closed attempt says nothing once another pull request is merged or open.
  const shown = merged.length || open.length ? [...merged, ...open] : prs;
  const title = [...shown.map(line), "Merged is not the same as in an image you can test."].join("\n");
  if (!prs.length) return { kind: "none", text: "No linked PR", title: "No pull request is linked to close this issue." };
  if (merged.length && open.length) return { kind: "partial", text: `${merged.length} of ${merged.length + open.length} fixes merged`, title };
  if (merged.length) {
    // Merged somewhere other than the default branch, like a release branch: say where.
    const bases = [...new Set(merged.map((p) => (p.base && p.main && p.base !== p.main ? p.base : "")))];
    const into = bases.length === 1 && bases[0] ? ` into ${bases[0]}` : "";
    return { kind: "merged", text: `${merged.length > 1 ? "Fixes" : "Fix"} merged ${refs(merged)}${into}`, title };
  }
  if (open.length) {
    const word = open.every((p) => p.draft) ? "draft" : "open";
    return { kind: "open", text: `${open.length > 1 ? "Fix PRs" : "Fix PR"} ${word} ${refs(open)}`, title };
  }
  return { kind: "closed", text: `Fix PR closed, not merged ${refs(prs)}`, title };
}

// GitHub sometimes returns an empty timeline for an issue inside a large aliased query, with no error.
// Small batches avoid most of it, and any empty answer is asked again on its own batch before it is trusted.
async function fetchChanges(keys, settings) {
  const { token } = settings;
  const fields = issueFields(settings.rules, settings.watch, settings.weights, settings.features?.fix);
  const out = {};
  const chunks = [];
  for (let i = 0; i < keys.length; i += BATCH) chunks.push(keys.slice(i, i + BATCH));
  const empty = [];
  await runLimited(chunks, CONCURRENCY, async (chunk) => {
    const { query, variables } = batchQuery(chunk, fields);
    const data = await graphql(token, query, variables);
    chunk.forEach((k, j) => {
      const issue = data[`i${j}`]?.issue;
      // In activity mode an issue counts as answered when either list has something. The issue's
      // author always comes back, so it does not count: the lists can still be silently empty.
      // A list that says it has items but returns none was emptied by GitHub too.
      const act = issue?.activity;
      const actGap = Boolean(act && act.totalCount > 0 && !act.nodes?.length);
      const answered = !actGap && (issue?.timelineItems?.nodes?.length || (settings.watch?.length && act?.nodes?.length));
      if (answered) out[k] = summarize(issue, settings, k);
      else empty.push(k);
    });
  });
  await runLimited(empty, CONCURRENCY, async (k) => {
    const { query, variables } = batchQuery([k], fields);
    const data = await graphql(token, query, variables);
    out[k] = summarize(data.i0?.issue, settings, k);
  });
  return out;
}

async function runLimited(items, limit, fn) {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  });
  await Promise.all(workers);
}

async function loadCardCache() {
  if (cardCacheLoaded) return;
  cardCacheLoaded = true;
  const { cards } = (await api.storage.session?.get("cards")) || {};
  for (const [k, c] of Object.entries(cards || {})) if (!cardCache.has(k)) cardCache.set(k, c);
}

function saveCardCache() {
  clearTimeout(cardSaveTimer);
  cardSaveTimer = setTimeout(() => api.storage.session?.set({ cards: Object.fromEntries(cardCache) }), 500);
}

function pruneCardCache(now) {
  for (const [k, c] of cardCache) if (now - c.ts >= CARD_KEEP_MS) cardCache.delete(k);
}

const isKey = (k) => /^[^/]+\/[^#]+#\d+$/.test(k);

// In "Who worked on it" mode answers depend on the columns and on who is watched (My cards adds the
// user), so each gets its own entry: two tabs on views with different columns, or the board and My
// cards, do not throw away or borrow each other's answers.
const cacheKey = (k, settings) => (settings.columns ? `${k}|${colsKey(settings)}|${(settings.watch || []).join(",")}` : k);

// gen: the settings generation when the caller read the settings, so an answer that started before a
// settings change is never cached. ttl: how old a cached answer may be.
// fresh: keys asked again whatever the cache holds, because the card just changed on screen.
async function lookupCards(keys, settings, { gen = generation, ttl = CARD_TTL_MS, fresh = [] } = {}) {
  await loadCardCache();
  const now = Date.now();
  pruneCardCache(now);
  const result = {};
  const missing = [];
  for (const k of new Set(keys)) {
    if (!isKey(k)) continue;
    const c = cardCache.get(cacheKey(k, settings));
    if (c && now - c.ts < ttl && !fresh.includes(k)) result[k] = c;
    else missing.push(k);
  }
  const answers = await fetchChanges(missing, settings);
  for (const [k, v] of Object.entries(answers)) {
    const entry = { ts: now, ...v };
    if (gen === generation) cardCache.set(cacheKey(k, settings), entry);
    result[k] = entry;
  }
  if (missing.length && gen === generation) saveCardCache();
  return result;
}

// Whatever is already known about these cards, however old (up to 30 minutes), without asking GitHub.
// The board draws this first, then asks for fresh answers with "lookup".
async function lookupCached(keys, view) {
  let settings = await withColumns(await getSettings(), view, false);
  if (!settings.token) return { result: {} };
  settings = await withMe(settings, false);
  await loadCardCache();
  pruneCardCache(Date.now());
  const result = {};
  for (const k of new Set(keys)) if (isKey(k) && cardCache.has(cacheKey(k, settings))) result[k] = cardCache.get(cacheKey(k, settings));
  return { result, ...boardView(settings) };
}

// --- The columns of the board view, for "Who worked on it" -------------------------------------
// Moving a card between the columns you see counts as working on it. GitHub says which field a
// view's columns (or groups, in a table) come from. No view, or a view without columns: the board's
// own Status. Each answer is kept for 10 minutes; the last one is also kept for My cards.

const VIEW_TTL_MS = 10 * 60 * 1000;
const VIEW_QUERY = `query($owner: String!, $number: Int!, $view: Int!) {
  organization(login: $owner) { projectV2(number: $number) { view(number: $view) {
    verticalGroupByFields(first: 1) { nodes { ... on ProjectV2FieldCommon { name } } }
    groupByFields(first: 1) { nodes { ... on ProjectV2FieldCommon { name } } }
  } } }
}`;
const viewCache = new Map(); // "owner/number/view" -> { ts, run }

// The view a board tab shows, as sent by the content script. It comes from the page, so it is checked.
function pageView(v) {
  if (!v || typeof v !== "object" || !/^[A-Za-z0-9-]+$/.test(String(v.owner))) return null;
  const number = Number(v.number);
  const view = Number(v.view);
  return Number.isInteger(number) && number > 0 && Number.isInteger(view) && view > 0 ? { owner: String(v.owner), number, view } : null;
}

// ask false: answer only from what is already known (the drawing-at-once path), never from GitHub.
async function columnsOf(settings, page, ask = true) {
  const { lastColumns: last } = (await api.storage.session?.get("lastColumns")) || {};
  const same = (a, b) => String(a?.owner).toLowerCase() === String(b?.owner).toLowerCase() && Number(a?.number) === Number(b?.number);
  if (page) {
    const key = `${page.owner}/${page.number}/${page.view}`.toLowerCase();
    let hit = viewCache.get(key);
    if (!hit || Date.now() - hit.ts >= VIEW_TTL_MS) {
      // After the worker restarts its memory is empty; the last view seen, if it is this one, still answers.
      if (!ask) return same(last, page) && last.view === page.view ? last : null;
      hit = { ts: Date.now() };
      hit.run = boardQuery({ ...settings, owner: page.owner, number: page.number }, VIEW_QUERY, { view: page.view })
        .then((p) => p?.view?.verticalGroupByFields?.nodes?.[0]?.name || p?.view?.groupByFields?.nodes?.[0]?.name || "Status")
        .catch((e) => {
          // A failed answer is not kept, and nothing is counted against wrong columns: the board shows
          // the error, and the next scan asks again.
          if (viewCache.get(key) === hit) viewCache.delete(key);
          throw e;
        });
      viewCache.set(key, hit);
    }
    const cols = { owner: page.owner, number: page.number, view: page.view, field: await hit.run };
    if (JSON.stringify(cols) !== JSON.stringify(last)) api.storage.session?.set({ lastColumns: cols });
    return cols;
  }
  // My cards: the last view seen, when it belongs to the project in the settings.
  return same(last, settings) ? last : { owner: settings.owner, number: settings.number, field: "Status" };
}

// In "Who worked on it" mode, adds the columns of the view to the settings.
async function withColumns(settings, view, ask = true) {
  if (settings.track !== "activity") return settings;
  const columns = await columnsOf(settings, pageView(view), ask);
  return columns ? { ...settings, columns } : settings;
}

// Answers depend on the columns in "Who worked on it" mode, so cached ones are kept apart per columns.
function colsKey(settings) {
  const c = settings.columns;
  return c ? `${c.owner}/${c.number}:${c.field}`.toLowerCase() : undefined;
}

// What the board needs besides the per-card answers, to draw them.
function boardView(settings) {
  return {
    statuses: settings.statuses, names: settings.names, features: settings.features, track: settings.track,
    ...(settings.features.fix ? { fixStatuses: settings.fixStatuses, fixNoPr: settings.fixNoPr } : {}),
    ...(settings.track === "activity" ? { weights: settings.weights, recent: settings.recent } : {}),
    ...(settings.others !== "show" && settings.me ? { others: settings.others, me: settings.me } : {}),
  };
}

// Fading or hiding others' cards needs your login: the saved account, else the one already known.
// Only when that is unknown and ask is true does it cost one call, once per worker.
async function withMe(settings, ask = true) {
  if (settings.others === "show") return settings;
  let me = settings.account || viewerLogin;
  if (!me && ask) me = await getViewer(settings.token).catch(() => "");
  return me ? { ...settings, me } : settings;
}

async function lookup(keys, view, fresh = []) {
  const gen = generation;
  let settings = await getSettings();
  if (!settings.token) return { error: "no-token" };
  // With the badge switch off nobody is drawn, so no activity is asked for (card colours may still be on).
  if (!settings.features.badges) settings = { ...settings, watch: [] };
  // With badges, card colours and Fix status all off, the board shows only the copy button: nothing to ask.
  if (!settings.features.badges && !settings.rules.length && !settings.features.fix) return { result: {}, ...boardView(settings) };
  try {
    if (settings.watch.length) settings = await withColumns(settings, view);
    if (settings.features.badges) settings = await withMe(settings);
    return { result: await lookupCards(keys, settings, { gen, fresh }), ...boardView(settings) };
  } catch (e) {
    return { error: String(e.message || e), result: {}, ...boardView(settings) };
  }
}

// --- My cards: the cards the user holds -----------------------------------------------------------------------

async function getViewer(token) {
  if (!viewerLogin) viewerLogin = (await graphql(token, "query { viewer { login } }")).viewer.login;
  return viewerLogin;
}

// The project filter bar addresses a field by its slug: "QA Status" -> qa-status, "Status" -> status.
function fieldSlug(field) {
  return field.toLowerCase().trim().replace(/\s+/g, "-");
}

function quote(value) {
  return `"${String(value).replace(/"/g, "")}"`;
}

const itemsQuery = (fields) => `query($owner: String!, $number: Int!, $q: String!, $after: String) {
  organization(login: $owner) { projectV2(number: $number) { ...items } }
}
fragment items on ProjectV2 { url items(first: 100, after: $after, query: $q) {
  pageInfo { hasNextPage endCursor }
  nodes { content { ... on Issue { number ${fields} } } }
} }`;
const ITEMS_QUERY = itemsQuery("title url state repository { nameWithOwner }");
const SUGGEST_QUERY = itemsQuery(`repository { nameWithOwner }
assignees(first: 10) { nodes { login name } }
labels(first: 30) { nodes { name } }
issueFieldValues(first: 30) { nodes {
  ... on IssueFieldSingleSelectValue { name field { ... on IssueFieldSingleSelect { name } } }
  ... on IssueFieldTextValue { value field { ... on IssueFieldText { name } } }
} }`);

// A board belongs to an organization or a user. Ask as an organization first, then once as a user.
async function boardQuery(settings, query, variables) {
  const vars = { owner: settings.owner, number: settings.number, ...variables };
  try {
    const data = await graphql(settings.token, query, vars);
    if (data.organization?.projectV2) return data.organization.projectV2;
  } catch (e) {
    if (!/organization/i.test(String(e.message))) throw e;
  }
  const data = await graphql(settings.token, query.replace("organization(login: $owner)", "user(login: $owner)"), vars);
  if (!data.user?.projectV2) throw new Error(`Project ${settings.owner}/${settings.number} not found, or the token cannot read it.`);
  return data.user.projectV2;
}

async function projectItems(settings, q, query = ITEMS_QUERY) {
  const out = [];
  let after = null;
  for (;;) {
    const project = await boardQuery(settings, query, { q, after });
    for (const n of project.items.nodes) if (n.content?.number) out.push(n.content);
    if (!project.items.pageInfo.hasNextPage || out.length >= MAX_ITEMS) return { items: out, url: project.url };
    after = project.items.pageInfo.endCursor;
  }
}

async function buildBasket() {
  const gen = generation;
  const settings = await getSettings();
  if (!settings.features.cards) return { error: "off" };
  if (!settings.token) return { error: "no-token" };
  if (!settings.owner || !Number.isInteger(settings.number)) return { error: "no-board" };
  if (settings.track === "activity") return activityBasket(settings, gen);
  if (!settings.statuses.length) return { error: "Add at least one status in the settings." };
  const login = await getViewer(settings.token);
  const q = `${settings.basketFilter} ${fieldSlug(settings.field)}:${settings.statuses.map(quote).join(",")}`.trim();
  const { items, url } = await projectItems(settings, q);
  const keys = items.map((it) => `${it.repository.nameWithOwner}#${it.number}`);
  const who = await lookupCards(keys, settings, { gen });
  const groups = settings.statuses.map((status) => ({ status, items: [] }));
  items.forEach((it, i) => {
    const w = who[keys[i]];
    if (!w || w.login?.toLowerCase() !== login.toLowerCase()) return;
    const g = groups.find((x) => x.status.toLowerCase() === String(w.status).toLowerCase());
    if (g) g.items.push({ repo: it.repository.nameWithOwner, number: it.number, title: it.title, url: it.url, state: it.state, at: w.at, tags: w.tags || [] });
  });
  for (const g of groups) g.items.sort((a, b) => a.at.localeCompare(b.at)); // longest held first
  return { login, groups, project: `${settings.owner}/${settings.number}`, projectUrl: url, updated: Date.now() };
}

// Who worked on it: the open cards the user worked on, longest since they last did something first.
// The user is always counted here, even when not on the watch list.
// There is no status to filter by, so every open card on the board is read (cached like the board's).
// My cards is not on a board view: it uses the columns of the last view the board showed.
async function activityBasket(settings, gen) {
  const login = await getViewer(settings.token);
  const me = login.toLowerCase();
  // My cards always counts the user, whether or not they are on the watch list.
  if (!settings.watch.includes(me)) settings = { ...settings, watch: [...settings.watch, me] };
  settings = await withColumns(settings, null);
  const { items, url } = await projectItems(settings, `${settings.basketFilter} is:open`.trim());
  const keys = items.map((it) => `${it.repository.nameWithOwner}#${it.number}`);
  const who = await lookupCards(keys, settings, { gen, ttl: ACTIVITY_BASKET_TTL_MS });
  const group = { status: "Active", items: [] };
  items.forEach((it, i) => {
    const people = who[keys[i]]?.people || [];
    const mine = people.find((p) => p.login.toLowerCase() === me);
    if (!mine) return;
    const others = people.filter((p) => p !== mine).map((p) => settings.names[p.login.toLowerCase()]?.name || p.name || p.login);
    group.items.push({ repo: it.repository.nameWithOwner, number: it.number, title: it.title, url: it.url, state: it.state, at: mine.at, with: others, tags: who[keys[i]].tags || [] });
  });
  group.items.sort((a, b) => a.at.localeCompare(b.at));
  return { login, groups: [group], track: "activity", project: `${settings.owner}/${settings.number}`, projectUrl: url, updated: Date.now() };
}

async function setBadge(data) {
  const n = data?.groups?.[0]?.items.length;
  await api.action.setBadgeBackgroundColor({ color: "#16a34a" });
  const setupNeeded = ["no-token", "no-board", "off"].includes(data?.error);
  await api.action.setBadgeText({ text: n ? String(n) : data?.error && !setupNeeded ? "!" : "" });
  await api.action.setTitle({
    title: data?.groups
      ? `GitHub Board Toolkit: ${data.groups.map((g) => `${g.items.length} ${g.status}`).join(", ")}`
      : "GitHub Board Toolkit",
  });
}

function basket(force = false) {
  if (!force && basketCache && Date.now() - basketCache.ts < BASKET_TTL_MS) return Promise.resolve(basketCache.data);
  basketRun ??= (async () => {
    const gen = generation;
    let data;
    try {
      data = await buildBasket();
    } catch (e) {
      data = { error: String(e.message || e) };
    }
    if (!data.error && gen === generation) {
      basketCache = { ts: Date.now(), data };
      // A snapshot in session storage lets the popup paint instantly, even after the worker restarts.
      await api.storage.session?.set({ basketSnapshot: data });
    }
    await setBadge(data);
    return data;
  })().finally(() => { basketRun = null; });
  return basketRun;
}

// --- Suggestions for the settings page -------------------------------------------------------
// What the board's issues use: labels, field names with their values, repositories and assignees.
// The settings page turns them into dropdowns so names are picked, not typed.

// The board's own Status column and its options, so "Status" shows up next to the issue fields.
const STATUS_FIELD_QUERY = `query($owner: String!, $number: Int!) {
  organization(login: $owner) { projectV2(number: $number) { field(name: "Status") { ... on ProjectV2SingleSelectField { name options { name } } } } }
}`;

async function boardStatusOptions(settings) {
  const field = (await boardQuery(settings, STATUS_FIELD_QUERY)).field;
  return field?.options ? { name: field.name, values: field.options.map((o) => o.name) } : null;
}

// Reading the whole board is the largest request, so the answer is kept for 10 minutes.
function suggestions() {
  if (suggestCache && Date.now() - suggestCache.ts < SUGGEST_TTL_MS) return Promise.resolve(suggestCache.data);
  const gen = generation;
  suggestRun ??= readSuggestions()
    .then((data) => {
      if (!data.error && data.ready && gen === generation) suggestCache = { ts: Date.now(), data };
      return data;
    })
    .finally(() => { suggestRun = null; });
  return suggestRun;
}

async function readSuggestions() {
  const settings = await getSettings();
  const empty = { labels: [], fields: {}, repos: [], logins: [], people: [] };
  if (!settings.token || !settings.owner || !Number.isInteger(settings.number)) return empty;
  try {
    const { items, url } = await projectItems(settings, "", SUGGEST_QUERY);
    const labels = new Map();
    const fields = new Map(); // lower-case name -> { name, type: "select" | "text", values: Map }
    const repos = new Set();
    const logins = new Map(); // lower-case login -> { login, name }
    for (const it of items) {
      if (it.repository?.nameWithOwner) repos.add(it.repository.nameWithOwner);
      for (const l of it.labels?.nodes || []) if (l?.name && !labels.has(l.name.toLowerCase())) labels.set(l.name.toLowerCase(), l.name);
      for (const a of it.assignees?.nodes || []) {
        if (a?.login && !logins.has(a.login.toLowerCase())) logins.set(a.login.toLowerCase(), { login: a.login, name: String(a.name || "").trim().split(/\s+/)[0] });
      }
      for (const v of it.issueFieldValues?.nodes || []) {
        const name = v?.field?.name;
        const value = String(v?.name ?? v?.value ?? "").trim();
        if (!name) continue;
        // A single-select value comes back as "name", a text value as "value".
        if (!fields.has(name.toLowerCase())) fields.set(name.toLowerCase(), { name, type: v.name !== undefined ? "select" : "text", values: new Map() });
        const seen = fields.get(name.toLowerCase()).values;
        if (value && !seen.has(value.toLowerCase())) seen.set(value.toLowerCase(), value);
      }
    }
    const sorted = (list) => [...list].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    const people = [...logins.values()].sort((a, b) => a.login.localeCompare(b.login));
    const out = { labels: sorted(labels.values()), fields: {}, fieldTypes: {}, repos: sorted(repos), logins: people.map((p) => p.login), people, url };
    for (const f of fields.values()) {
      out.fields[f.name] = sorted(f.values.values());
      out.fieldTypes[f.name] = f.type;
    }
    // The board's own Status column, in the board's order (Todo, In progress, Done). Kept apart from the
    // issue fields: badges can follow it, but highlight rules only read issue fields and labels.
    out.boardStatus = await boardStatusOptions(settings).catch(() => null);
    out.ready = true;
    return out;
  } catch (e) {
    return { ...empty, error: String(e.message || e) };
  }
}

// --- Wiring ----------------------------------------------------------------------------------

// Connecting: who the token belongs to, and for classic tokens (which list their scopes) whether it
// can read projects. Fine-grained tokens list none, so nothing is said about them.
async function testToken(token) {
  try {
    const res = await post(String(token || "").trim(), "query { viewer { login name } }", {});
    if (res.status === 401) return { rejected: true, error: "GitHub rejected this token. Check that you copied all of it." };
    if (!res.ok) return { error: `GitHub API responded with HTTP ${res.status}.` };
    const viewer = res.json?.data?.viewer;
    if (!viewer?.login) return { error: res.json?.errors?.map((e) => e.message).join("; ") || "That token did not work." };
    const scopes = String(res.headers?.get?.("x-oauth-scopes") || "").split(",").map((x) => x.trim()).filter(Boolean);
    api.storage.session?.remove("tokenRejected");
    return { login: viewer.login, name: viewer.name || "", missing: scopes.length && !scopes.some((x) => x === "read:project" || x === "project") ? "read:project" : "" };
  } catch (e) {
    return { error: String(e.message || e) };
  }
}

api.runtime.onMessage.addListener((msg, sender, reply) => {
  // Only accept messages from this extension's own pages and content scripts.
  if (sender.id !== api.runtime.id) return false;
  if (msg?.type === "lookup") {
    const keys = Array.isArray(msg.keys) ? msg.keys.slice(0, 1000) : [];
    const fresh = Array.isArray(msg.fresh) ? msg.fresh.filter((k) => keys.includes(k)).slice(0, MAX_FRESH) : [];
    lookup(keys, msg.view, fresh).then(reply);
  }
  else if (msg?.type === "lookupCached") lookupCached(Array.isArray(msg.keys) ? msg.keys.slice(0, 1000) : [], msg.view).then(reply);
  else if (msg?.type === "basket") basket(msg.force === true).then(reply);
  else if (msg?.type === "basketSnapshot") (api.storage.session ? api.storage.session.get("basketSnapshot") : Promise.resolve({})).then((s) => reply(s.basketSnapshot || null));
  else if (msg?.type === "testToken") testToken(msg.token).then(reply);
  else if (msg?.type === "suggestions") suggestions().then(reply);
  else if (msg?.type === "openOptions") api.runtime.openOptionsPage().then(() => reply({}));
  else return false;
  return true;
});

// With My cards on, the icon opens the popup and an alarm keeps its number fresh. With it off, the
// icon opens the settings, there is no number, and nothing runs in the background. Calls run one
// after another, so two of them never both create the alarm.
let switching = Promise.resolve();
function applyCardsSwitch() {
  switching = switching.then(applyCardsSwitchNow, applyCardsSwitchNow);
  return switching;
}

async function applyCardsSwitchNow() {
  const { features } = await getSettings();
  await api.action.setPopup({ popup: features.cards ? "src/popup/popup.html" : "" });
  // Created only when missing: creating it again would restart the timer on every worker start.
  if (features.cards) {
    if (!(await api.alarms.get(ALARM))) api.alarms.create(ALARM, { periodInMinutes: ALARM_MINUTES, delayInMinutes: 0.1 });
  } else {
    await api.alarms.clear(ALARM);
    await setBadge({ error: "off" });
  }
}

api.action.onClicked.addListener(() => api.runtime.openOptionsPage());
// Applied every time the worker starts, not only on install or browser start, so the icon always
// matches the saved switch.
applyCardsSwitch();
api.alarms.onAlarm.addListener((a) => { if (a.name === ALARM) basket(true); });
// One Save writes and removes several keys; the refresh waits a moment so it runs once.
let refreshTimer = null;
// Keys that do not change what is asked from GitHub: who is connected, and whether others' cards
// are faded or hidden. Writing them must not throw the caches away.
const STATE_KEYS = ["account", "others"];
api.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || Object.keys(changes).every((k) => STATE_KEYS.includes(k))) return;
  generation++;
  cardCache.clear();
  cardCacheLoaded = true; // the saved copy is out of date too
  clearTimeout(cardSaveTimer);
  api.storage.session?.remove("cards");
  basketCache = null;
  suggestCache = null;
  if (changes.token) viewerLogin = null;
  api.storage.session?.remove("basketSnapshot");
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => applyCardsSwitch().then(() => basket(true)), 300);
});
