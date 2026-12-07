// Background script (service worker on Chromium, event page on Firefox).
// It runs every GitHub GraphQL call so the token never reaches a page, and keeps
// the toolbar count of the user's cards (My cards) up to date.
const api = typeof browser !== "undefined" && browser.runtime ? browser : chrome;

const GRAPHQL_URL = "https://api.github.com/graphql";
const CARD_TTL_MS = 2 * 60 * 1000; // after this a card is asked again
const CARD_KEEP_MS = 30 * 60 * 1000; // until this an old answer can still be drawn while a fresh one loads
const BASKET_TTL_MS = 60 * 1000;
const BATCH = 10;
const CONCURRENCY = 4;
const SUGGEST_TTL_MS = 10 * 60 * 1000;
const MAX_ITEMS = 500;
const ALARM = "refresh-basket";
const ALARM_MINUTES = 5;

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

async function getSettings() {
  const s = await api.storage.local.get(["token", "field", "statuses", "project", "basketFilter", "hiddenRepos", "basketExtra", "names", "highlights", "badgesOn", "cardsOn", "coloursOn", "copyOn", ...QGT_LEGACY_KEYS]);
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
    features: { badges: s.badgesOn ?? DEFAULTS.badgesOn, cards: s.cardsOn ?? DEFAULTS.cardsOn, copy: s.copyOn ?? DEFAULTS.copyOn },
  };
}

async function graphql(token, query, variables = {}) {
  const res = await fetch(GRAPHQL_URL, {
    method: "POST",
    headers: { Authorization: `bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  if (res.status === 401) throw new Error("GitHub rejected the token (401). Replace it in the extension settings.");
  if (res.status === 403 || res.status === 429) throw new Error("GitHub rate limit reached. Try again in a few minutes.");
  if (!res.ok) throw new Error(`GitHub API responded with HTTP ${res.status}.`);
  const json = await res.json();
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
  ... on ProjectV2ItemStatusChangedEvent { createdAt status actor { login ... on User { name } } project { number owner { ... on Organization { login } ... on User { login } } } }
  ... on IssueFieldChangedEvent { createdAt newValue actor { login ... on User { name } } issueField { ... on IssueFieldSingleSelect { name } } }
  ... on IssueFieldAddedEvent { createdAt value actor { login ... on User { name } } issueField { ... on IssueFieldSingleSelect { name } } }
} }`;

// Labels and field values are asked for only when a rule reads them.
function issueFields(rules = []) {
  return [rules.some((r) => r.target === "label") && LABELS, rules.some((r) => r.target === "field") && FIELD_VALUES, TIMELINE].filter(Boolean).join("\n");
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
  const field = String(settings.field || "").toLowerCase();
  const owner = String(settings.owner || "").toLowerCase();
  const events = (nodes || []).filter((n) => {
    if (n?.issueField) return n.issueField.name?.toLowerCase() === field;
    if (n?.project) return field === "status" && n.project.number === settings.number && String(n.project.owner?.login || "").toLowerCase() === owner;
    return false;
  });
  // Mixed event types are not guaranteed to come back in time order, so sort them.
  events.sort((x, y) => String(x.createdAt).localeCompare(String(y.createdAt)));
  const last = events[events.length - 1];
  if (!last) return { status: null };
  // The first word of the GitHub profile name, for people the settings do not name.
  const name = String(last.actor?.name || "").trim().split(/\s+/)[0] || null;
  return { status: last.newValue ?? last.value ?? last.status ?? null, login: last.actor?.login ?? "ghost", name, at: last.createdAt };
}

// Who set the status, plus a { text, color, value? } tag for each card colour rule that matches,
// in the order of the settings. value is the field value a tag stands for.
function summarize(issue, settings) {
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
  return { ...latestChange(issue?.timelineItems?.nodes, settings), tags };
}

// GitHub sometimes returns an empty timeline for an issue inside a large aliased query, with no error.
// Small batches avoid most of it, and any empty answer is asked again on its own batch before it is trusted.
async function fetchChanges(keys, settings) {
  const { token } = settings;
  const fields = issueFields(settings.rules);
  const out = {};
  const chunks = [];
  for (let i = 0; i < keys.length; i += BATCH) chunks.push(keys.slice(i, i + BATCH));
  const empty = [];
  await runLimited(chunks, CONCURRENCY, async (chunk) => {
    const { query, variables } = batchQuery(chunk, fields);
    const data = await graphql(token, query, variables);
    chunk.forEach((k, j) => {
      const issue = data[`i${j}`]?.issue;
      if (issue?.timelineItems?.nodes?.length) out[k] = summarize(issue, settings);
      else empty.push(k);
    });
  });
  await runLimited(empty, CONCURRENCY, async (k) => {
    const { query, variables } = batchQuery([k], fields);
    const data = await graphql(token, query, variables);
    out[k] = summarize(data.i0?.issue, settings);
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

async function lookupCards(keys, settings) {
  const gen = generation;
  await loadCardCache();
  const now = Date.now();
  pruneCardCache(now);
  const result = {};
  const missing = [];
  for (const k of new Set(keys)) {
    if (!isKey(k)) continue;
    const c = cardCache.get(k);
    if (c && now - c.ts < CARD_TTL_MS) result[k] = c;
    else missing.push(k);
  }
  const fresh = await fetchChanges(missing, settings);
  for (const [k, v] of Object.entries(fresh)) {
    const entry = { ts: now, ...v };
    if (gen === generation) cardCache.set(k, entry);
    result[k] = entry;
  }
  if (missing.length && gen === generation) saveCardCache();
  return result;
}

// Whatever is already known about these cards, however old (up to 30 minutes), without asking GitHub.
// The board draws this first, then asks for fresh answers with "lookup".
async function lookupCached(keys) {
  const settings = await getSettings();
  if (!settings.token) return { result: {} };
  await loadCardCache();
  pruneCardCache(Date.now());
  const result = {};
  for (const k of new Set(keys)) if (isKey(k) && cardCache.has(k)) result[k] = cardCache.get(k);
  return { result, statuses: settings.statuses, names: settings.names, features: settings.features };
}

async function lookup(keys) {
  const settings = await getSettings();
  if (!settings.token) return { error: "no-token" };
  // With badges and card colours both off, the board shows only the copy button: nothing to ask.
  if (!settings.features.badges && !settings.rules.length) return { result: {}, statuses: settings.statuses, names: settings.names, features: settings.features };
  try {
    return { result: await lookupCards(keys, settings), statuses: settings.statuses, names: settings.names, features: settings.features };
  } catch (e) {
    return { error: String(e.message || e), result: {}, statuses: settings.statuses, names: settings.names, features: settings.features };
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
  const settings = await getSettings();
  if (!settings.features.cards) return { error: "off" };
  if (!settings.token) return { error: "no-token" };
  if (!settings.owner || !Number.isInteger(settings.number)) return { error: "no-board" };
  if (!settings.statuses.length) return { error: "Add at least one status in the settings." };
  const login = await getViewer(settings.token);
  const q = `${settings.basketFilter} ${fieldSlug(settings.field)}:${settings.statuses.map(quote).join(",")}`.trim();
  const { items, url } = await projectItems(settings, q);
  const keys = items.map((it) => `${it.repository.nameWithOwner}#${it.number}`);
  const who = await lookupCards(keys, settings);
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
    const { items } = await projectItems(settings, "", SUGGEST_QUERY);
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
    const out = { labels: sorted(labels.values()), fields: {}, fieldTypes: {}, repos: sorted(repos), logins: people.map((p) => p.login), people };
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

async function testToken(token) {
  try {
    const data = await graphql(String(token || "").trim(), "query { viewer { login } }");
    return { login: data.viewer.login };
  } catch (e) {
    return { error: String(e.message || e) };
  }
}

api.runtime.onMessage.addListener((msg, sender, reply) => {
  // Only accept messages from this extension's own pages and content scripts.
  if (sender.id !== api.runtime.id) return false;
  if (msg?.type === "lookup") lookup(Array.isArray(msg.keys) ? msg.keys.slice(0, 1000) : []).then(reply);
  else if (msg?.type === "lookupCached") lookupCached(Array.isArray(msg.keys) ? msg.keys.slice(0, 1000) : []).then(reply);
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
api.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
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
