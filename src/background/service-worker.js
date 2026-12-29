// Background script (service worker on Chromium, event page on Firefox).
// It runs every GitHub GraphQL call so the token never reaches a page, and keeps
// the toolbar count of the user's cards (My cards) up to date.
const api = typeof browser !== "undefined" && browser.runtime ? browser : chrome;

const GRAPHQL_URL = "https://api.github.com/graphql";
const CARD_TTL_MS = 2 * 60 * 1000; // after this a card is asked again
const PENDING_TTL_MS = 15 * 1000; // a pending answer (see latestChange) is asked again after this
const PENDING_WINDOW_MS = 10 * 60 * 1000; // only for an issue changed this recently (see latestChange)
const BASKET_FRESH_MS = 5 * 1000; // My cards does not ask again about an answer younger than this
const RATE_PAUSE_MS = 60 * 1000; // after a rate limit with no reset time, nothing is asked for this long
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
  const s = await api.storage.local.get(["token", "field", "statuses", "project", "basketFilter", "hiddenRepos", "basketExtra", "names", "highlights", "badgesOn", "cardsOn", "coloursOn", "copyOn", "track", "watch", "activityWeights", "activityRecent", "others", "account", ...QGT_LEGACY_KEYS]);
  const [owner, number] = String(s.project || DEFAULTS.project).split("/");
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
    features: { badges: s.badgesOn ?? DEFAULTS.badgesOn, cards: s.cardsOn ?? DEFAULTS.cardsOn, copy: s.copyOn ?? DEFAULTS.copyOn },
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
      } else if (res.status === 403) {
        // A secondary rate limit is a 403 that only its message tells apart from a refused token.
        json = await res.json().catch(() => null);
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

// After GitHub's rate limit is hit, nothing is asked until it resets, so scans do not keep failing.
let pausedUntil = 0;
const pauseText = () => `GitHub rate limit reached. Trying again at ${new Date(pausedUntil).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`;

function pause(resetSeconds) {
  pausedUntil = Math.max(pausedUntil, resetSeconds > 0 ? resetSeconds * 1000 : Date.now() + RATE_PAUSE_MS);
  return new Error(pauseText());
}

async function graphql(token, query, variables = {}) {
  if (Date.now() < pausedUntil) throw new Error(pauseText());
  const res = await post(token, query, variables);
  const header = (name) => res.headers?.get?.(name) ?? null;
  if (res.status === 401) {
    // The settings page shows it on the connected card while this token is the one saved. Only the
    // token's last characters are kept, to tell it apart from a newer one.
    api.storage.session?.set({ tokenRejected: token.slice(-6) });
    throw new Error("GitHub rejected the token (401). Replace it in the extension settings.");
  }
  const spent = header("x-ratelimit-remaining") === "0";
  const wait = Number(header("retry-after"));
  if (res.status === 429 || (res.status === 403 && (spent || wait > 0 || /rate limit/i.test(String(res.json?.message))))) {
    // A secondary limit says how long to wait; the hourly limit says when it resets. Otherwise a minute.
    throw pause(wait > 0 ? Date.now() / 1000 + wait : spent ? Number(header("x-ratelimit-reset")) : 0);
  }
  if (res.status === 403) throw new Error("GitHub refused the request (403). If your organization uses SAML single sign-on, authorize the token for it.");
  if (!res.ok) throw new Error(`GitHub API responded with HTTP ${res.status}.`);
  const json = res.json || {};
  if (json.errors?.some((e) => e.type === "RATE_LIMITED")) throw pause(spent ? Number(header("x-ratelimit-reset")) : 0);
  if (json.errors && !json.data) throw new Error(json.errors.map((e) => e.message).join("; "));
  return json.data || {};
}

// --- Who set each card's status --------------------------------------------------------------

const LABELS = "labels(first: 30) { nodes { name } }";
const FIELD_VALUES = `issueFieldValues(first: 30) { nodes {
  ... on IssueFieldSingleSelectValue { name field { ... on IssueFieldSingleSelect { name } } }
  ... on IssueFieldTextValue { value field { ... on IssueFieldText { name } } }
} }`;
const TIMELINE = `timelineItems(last: 100, itemTypes: [ISSUE_FIELD_CHANGED_EVENT, ISSUE_FIELD_ADDED_EVENT, ISSUE_FIELD_REMOVED_EVENT, PROJECT_V2_ITEM_STATUS_CHANGED_EVENT]) { nodes {
  ... on ProjectV2ItemStatusChangedEvent { createdAt status actor { __typename login ... on User { name } } project { number owner { ... on Organization { login } ... on User { login } } } }
  ... on IssueFieldChangedEvent { createdAt newValue actor { __typename login ... on User { name } } issueField { ... on IssueFieldSingleSelect { name } } }
  ... on IssueFieldAddedEvent { createdAt value actor { __typename login ... on User { name } } issueField { ... on IssueFieldSingleSelect { name } } }
  ... on IssueFieldRemovedEvent { __typename createdAt actor { __typename login ... on User { name } } issueField { ... on IssueFieldSingleSelect { name } } }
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
// field: the followed field. When it is an issue field (not the board's Status), its current value is
// asked for too: GitHub can log a field's first value with the value left blank (see eventValue).
function issueFields(rules = [], watch = [], weights = DEFAULTS.activityWeights, field = "") {
  const issueField = Boolean(field) && field.toLowerCase() !== "status";
  return [issueField && !watch.length && "updatedAt", rules.some((r) => r.target === "label") && LABELS, (issueField || rules.some((r) => r.target === "field")) && FIELD_VALUES, TIMELINE, watch.length && activityQuery(weights)].filter(Boolean).join("\n");
}

// Whether a timeline event changed the followed field: an issue field with that name, or the board's
// own Status column on this board when the setting is "Status".
function isTracked(n, settings) {
  const field = String(settings.field || "").toLowerCase();
  if (n?.issueField) return n.issueField.name?.toLowerCase() === field;
  if (n?.project) return field === "status" && n.project.number === settings.number && String(n.project.owner?.login || "").toLowerCase() === String(settings.owner || "").toLowerCase();
  return false;
}

// The field whose changes count: the setting, or in "Who worked on it" the columns of the board view.
function followedField(settings) {
  return String((settings.track === "activity" ? (settings.columns || settings).field : settings.field) || "");
}

// An issue field's value on the issue now, "" when it has none or it was not asked for. "" is never
// read as "cleared": GitHub can leave a list out of a large query, so clearing comes from its event.
function currentValue(issue, name) {
  const v = (issue?.issueFieldValues?.nodes || []).find((x) => x?.field?.name?.toLowerCase() === String(name).toLowerCase());
  return v ? String(v.name ?? v.value ?? "").trim() : "";
}

const cleared = (e) => e?.__typename === "IssueFieldRemovedEvent";

// The followed field's changes, oldest first. Mixed event types are not guaranteed to come back in
// time order, so they are sorted.
function trackedEvents(nodes, settings) {
  return (nodes || []).filter((n) => isTracked(n, settings)).sort((x, y) => String(x.createdAt).localeCompare(String(y.createdAt)));
}

// The value an event set: "" when it cleared the field. GitHub can log a field's first value
// (IssueFieldAddedEvent) with the value left blank. The latest change is what the issue holds now, so
// a blank latest event takes the current value; an older blank one stays null, since the value it set
// is not known.
function eventValue(e, last, current) {
  if (cleared(e)) return "";
  return e.newValue ?? e.value ?? e.status ?? (e === last && current ? current : null);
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
  const moves = trackedEvents(issue?.timelineItems?.nodes, cols);
  const current = currentValue(issue, cols.field || "");
  for (const n of issue?.timelineItems?.nodes || []) {
    const name = n?.issueField?.name || (n?.project ? "Status" : "");
    if (!name) continue;
    if (isTracked(n, cols)) {
      const to = eventValue(n, moves[moves.length - 1], current);
      note(n.actor, n.createdAt, to ? `moved it to ${to}` : to === "" ? `cleared ${name}` : "moved it", "move");
    } else note(n.actor, n.createdAt, `changed ${name}`, "fields");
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
// current: the field's value on the issue now ("" when unknown). When the history disagrees with it
// (the latest change logged another value, cleared the field, or nothing is logged), GitHub has the
// value but has not logged the move yet: the answer is pending, with no person, and is asked again
// soon. Only for an issue changed in the last 10 minutes (updatedAt), so an old mismatch is not asked
// over and over. changedAt is when the latest change happened, so the board can tell an answer given
// before a move it saw.
function latestChange(nodes, settings, current = "", updatedAt = "") {
  const events = trackedEvents(nodes, settings);
  const last = events[events.length - 1];
  const logged = last && (cleared(last) ? "" : (last.newValue ?? last.value ?? last.status ?? null));
  if (current && (!last || (logged !== null && logged.toLowerCase() !== current.toLowerCase()))) {
    return { status: current, login: null, ...(Date.now() - Date.parse(updatedAt || 0) < PENDING_WINDOW_MS ? { pending: true } : {}) };
  }
  if (!last) return { status: null };
  const changedAt = last.createdAt;
  if (cleared(last)) return { status: null, changedAt };
  const value = (e) => eventValue(e, last, current);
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
  if (!by) return { status, login: null, changedAt };
  // The first word of the GitHub profile name, for people the settings do not name.
  const name = String(by.actor?.name || "").trim().split(/\s+/)[0] || null;
  return { status, login: by.actor?.login ?? "ghost", name, at: by.createdAt, changedAt };
}

// Who set the status, plus a { text, color, value? } tag for each card colour rule that matches,
// in the order of the settings. value is the field value a tag stands for.
function summarize(issue, settings) {
  const fieldValue = (name) => currentValue(issue, name);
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
  if (settings.track === "activity") {
    // Only the newest activity is read. When an issue has more, older comments are not counted.
    const activity = issue?.activity;
    const partial = Boolean(activity && activity.totalCount > (activity.nodes || []).length);
    return { people: participants(issue, settings), ...(partial ? { partial } : {}), tags };
  }
  return { ...latestChange(issue?.timelineItems?.nodes, settings, currentValue(issue, followedField(settings)), issue?.updatedAt), tags };
}

// GitHub sometimes returns an empty timeline for an issue inside a large aliased query, with no error.
// Small batches avoid most of it, and any empty answer is asked again on its own batch before it is trusted.
// onAnswer(key, answer) gets each answer as it arrives, so the batches that came back are kept when
// a later one fails. After a failure no more batches are sent, and that error is thrown at the end.
async function fetchChanges(keys, settings, onAnswer) {
  const { token } = settings;
  const fields = issueFields(settings.rules, settings.watch, settings.weights, followedField(settings));
  const chunks = [];
  for (let i = 0; i < keys.length; i += BATCH) chunks.push(keys.slice(i, i + BATCH));
  const empty = [];
  let failed = null;
  // After a failure nothing more is sent: the next would most likely fail the same way.
  const tryEach = (fn) => async (item) => {
    if (failed) return;
    try {
      await fn(item);
    } catch (e) {
      failed ??= e;
    }
  };
  await runLimited(chunks, CONCURRENCY, tryEach(async (chunk) => {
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
      if (answered) onAnswer(k, summarize(issue, settings));
      else empty.push(k);
    });
  }));
  await runLimited(empty, CONCURRENCY, tryEach(async (k) => {
    const { query, variables } = batchQuery([k], fields);
    const data = await graphql(token, query, variables);
    onAnswer(k, summarize(data.i0?.issue, settings));
  }));
  if (failed) throw failed;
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
// fetched: filled with the keys asked from GitHub this time (the rest came from the cache).
async function lookupCards(keys, settings, { gen = generation, ttl = CARD_TTL_MS, fresh = [], fetched = new Set() } = {}) {
  await loadCardCache();
  const now = Date.now();
  pruneCardCache(now);
  const result = {};
  const missing = [];
  for (const k of new Set(keys)) {
    if (!isKey(k)) continue;
    const c = cardCache.get(cacheKey(k, settings));
    if (c && now - c.ts < (c.pending ? Math.min(ttl, PENDING_TTL_MS) : ttl) && !fresh.includes(k)) result[k] = c;
    else missing.push(k);
  }
  const keep = (k, v) => {
    fetched.add(k);
    const entry = { ts: now, ...v };
    if (gen === generation) cardCache.set(cacheKey(k, settings), entry);
    result[k] = entry;
  };
  try {
    await fetchChanges(missing, settings, keep);
  } catch (e) {
    // What did arrive is cached and still drawn; the error says why the rest is missing.
    throw Object.assign(e, { partial: result });
  } finally {
    if (fetched.size && gen === generation) saveCardCache();
  }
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
    statuses: settings.statuses, field: settings.field, names: settings.names, features: settings.features, track: settings.track,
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

// columns: the board asks for the field its columns come from (see staleCards in the board script).
async function lookup(keys, view, fresh = [], columns = false) {
  const gen = generation;
  let settings = await getSettings();
  if (!settings.token) return { error: "no-token" };
  // With the badge switch off nobody is drawn, so no activity is asked for (card colours may still be on).
  if (!settings.features.badges) settings = { ...settings, watch: [] };
  // With badges and card colours both off, the board shows only the copy button: nothing to ask.
  if (!settings.features.badges && !settings.rules.length) return { result: {}, ...boardView(settings) };
  try {
    if (settings.watch.length) settings = await withColumns(settings, view);
    if (settings.features.badges) settings = await withMe(settings);
    // Only when the board asks: the field the view's columns come from, cached per view. It is not
    // asked otherwise, and when it cannot be read the board goes on without it.
    const page = columns && settings.features.badges && settings.track !== "activity" ? pageView(view) : null;
    const by = page ? (await columnsOf(settings, page).catch(() => null))?.field : undefined;
    return { result: await lookupCards(keys, settings, { gen, fresh }), ...boardView(settings), ...(by ? { columns: by } : {}) };
  } catch (e) {
    return { error: String(e.message || e), result: e.partial || {}, ...boardView(settings) };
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

// Answers My cards already asked again ("key|status|changedAt"): when the fresh one still disagrees
// with the board (a renamed option, a status logged under another name), it is not asked again on
// every build, even after the board refreshed it.
const basketRechecked = new Set();
const answerId = (k, a) => `${k}|${a.status}|${a.changedAt}`;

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
  const fetched = new Set();
  let who = await lookupCards(keys, settings, { gen, fetched });
  // The board says each of these cards is in one of your statuses. An answer from the cache that says
  // otherwise was given before GitHub logged a move: only those are asked again. One just fetched is
  // as fresh as it gets, so it is not asked twice.
  const wanted = new Set(settings.statuses.map((x) => x.toLowerCase()));
  // No status at all on the board's own Status means nothing was ever logged, so asking again changes
  // nothing; on an issue field it means the value was not set yet when the answer was given.
  const blankCounts = settings.field.toLowerCase() !== "status";
  // An answer only seconds old (the board just asked) is as fresh as asking again would be.
  const stale = keys.filter((k) => who[k] && !fetched.has(k) && Date.now() - who[k].ts >= BASKET_FRESH_MS && !basketRechecked.has(answerId(k, who[k]))
    && (who[k].pending || ((who[k].status || blankCounts) && !wanted.has(String(who[k].status).toLowerCase()))));
  if (stale.length) {
    const again = await lookupCards(stale, settings, { gen, fresh: stale });
    if (basketRechecked.size > 5000) basketRechecked.clear();
    for (const [k, v] of Object.entries(again)) basketRechecked.add(answerId(k, v));
    who = { ...who, ...again };
  }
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
    lookup(keys, msg.view, fresh, msg.columns === true).then(reply);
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
