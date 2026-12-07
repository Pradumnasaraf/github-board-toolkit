// Settings page. Shows friendly controls and stores the values the background script reads.
const api = typeof browser !== "undefined" && browser.runtime ? browser : chrome;

/* global QGT_DEFAULTS */
const DEFAULTS = QGT_DEFAULTS;
const KEYS = [
  "token", "field", "statuses", "project", "hiddenRepos", "basketExtra", "basketFilter", "names",
  "customerOn", "criticalOn", "customerColor", "criticalColor",
  "customerField", "customerLabel", "priorityField", "criticalPriority", "highlights",
];
const PEOPLE_COLORS = ["#38bdf8", "#f472b6", "#a78bfa", "#fb923c", "#2dd4bf", "#facc15", "#4ade80"];

// The exact origins the manifest declares. Chromium grants them at install; Firefox asks separately.
const SITE_ORIGINS = (() => {
  const m = api.runtime.getManifest();
  return [...new Set([...(m.host_permissions || []), ...(m.content_scripts || []).flatMap((c) => c.matches || [])])];
})();

const $ = (id) => document.getElementById(id);
const ui = {
  token: $("token"),
  org: $("org"),
  board: $("board"),
  extraFilter: $("extra-filter"),
  field: $("field"),
  people: $("people"),
  rules: $("rules"),
  customerOn: $("customer-on"),
  criticalOn: $("critical-on"),
  customerColor: $("customer-color"),
  criticalColor: $("critical-color"),
  customerField: $("customer-field"),
  customerLabel: $("customer-label"),
  priorityField: $("priority-field"),
  criticalPriority: $("critical-priority"),
  tokenResult: $("token-result"),
  saveResult: $("save-result"),
};

const splitList = (raw) => String(raw || "").split(",").map((s) => s.trim()).filter(Boolean);

function say(node, text, ok) {
  node.textContent = text;
  node.classList.remove("ok", "err");
  if (text) node.classList.add(ok ? "ok" : "err");
}

// --- Tag input (statuses, hidden repositories) --------------------------------------------------

function tagInput(box, input, { normalize = (v) => v } = {}) {
  let values = [];
  const render = () => {
    box.querySelectorAll(".tag").forEach((t) => t.remove());
    values.forEach((value, i) => {
      const tag = document.createElement("span");
      tag.className = "tag";
      tag.setAttribute("role", "listitem");
      const text = document.createElement("span");
      text.textContent = value;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "×";
      remove.setAttribute("aria-label", `Remove ${value}`);
      remove.addEventListener("click", () => {
        values.splice(i, 1);
        render();
        input.focus();
      });
      tag.append(text, remove);
      box.insertBefore(tag, input);
    });
  };
  const add = (raw) => {
    for (const v of splitList(raw).map(normalize).filter(Boolean)) {
      if (!values.some((x) => x.toLowerCase() === v.toLowerCase())) values.push(v);
    }
    input.value = "";
    render();
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      add(input.value);
    } else if (e.key === "Backspace" && !input.value && values.length) {
      values.pop();
      render();
    }
  });
  input.addEventListener("blur", () => add(input.value));
  box.addEventListener("click", (e) => { if (e.target === box) input.focus(); });
  return {
    get: () => {
      add(input.value);
      return values.slice();
    },
    set: (list) => {
      values = list.slice();
      render();
    },
  };
}

const statusTags = tagInput($("status-tags"), $("status-input"));
// Repositories show as short names; a pasted "owner/repo" or repository URL is shortened too.
const repoTags = tagInput($("repo-tags"), $("repo-input"), {
  normalize: (v) => v.replace(/^https?:\/\/github\.com\//, "").replace(/\/+$/, ""),
});

// --- Board: organization + number; a pasted board link fills both --------------------------------

function fromBoardLink(text) {
  const m = String(text).match(/github\.com\/(?:orgs|users)\/([^/\s]+)\/projects\/(\d+)/) || String(text).match(/^\s*([A-Za-z0-9-]+)\/(\d+)\s*$/);
  return m ? { org: m[1], board: m[2] } : null;
}

for (const el of [ui.org, ui.board]) {
  el.addEventListener("input", () => {
    const parsed = fromBoardLink(el.value);
    if (!parsed) return;
    ui.org.value = parsed.org;
    ui.board.value = parsed.board;
  });
}

// Old installs stored one raw filter; split it into hidden repositories and the rest.
function splitLegacyFilter(filter) {
  const repos = [];
  const rest = String(filter || "").replace(/(^|\s)-repo:(\S+)/g, (_, sp, list) => {
    repos.push(...splitList(list));
    return sp;
  });
  return { repos, extra: rest.trim().replace(/\s+/g, " ") };
}

const shortRepo = (repo, org) => (repo.toLowerCase().startsWith(`${org.toLowerCase()}/`) ? repo.slice(org.length + 1) : repo);
const fullRepo = (repo, org) => (repo.includes("/") ? repo : `${org}/${repo}`);

// --- Highlights: toggle + colour ------------------------------------------------------------------

function paintSwatch(input) {
  input.closest(".swatch").style.setProperty("--swatch", input.value);
}

function syncHighlights() {
  paintSwatch(ui.customerColor);
  paintSwatch(ui.criticalColor);
  ui.customerOn.closest(".toggle-row").classList.toggle("off", !ui.customerOn.checked);
  ui.criticalOn.closest(".toggle-row").classList.toggle("off", !ui.criticalOn.checked);
}
for (const el of [ui.customerColor, ui.criticalColor, ui.customerOn, ui.criticalOn]) el.addEventListener("input", syncHighlights);

// --- People: one row per person; stored as "login = Name #colour" lines ----------------------------

function parsePeople(raw) {
  const out = [];
  for (const line of String(raw || "").split("\n")) {
    const m = line.match(/^\s*@?([A-Za-z0-9-]+)\s*[=:]\s*(.*?)\s*(#[0-9a-fA-F]{3,8})?\s*$/);
    if (m) out.push({ login: m[1], name: m[2], color: m[3] || "" });
  }
  return out;
}

function addPersonRow(person = {}) {
  const row = $("person-tpl").content.firstElementChild.cloneNode(true);
  const login = row.querySelector(".p-login");
  const name = row.querySelector(".p-name");
  const color = row.querySelector(".p-color");
  const preview = row.querySelector(".chip-preview");
  login.value = person.login || "";
  name.value = person.name || "";
  color.value = person.color || PEOPLE_COLORS[ui.people.children.length % PEOPLE_COLORS.length];
  const sync = () => {
    paintSwatch(color);
    row.style.setProperty("--swatch", color.value);
    preview.textContent = name.value.trim() || login.value.trim() || "Name";
  };
  for (const el of [login, name, color]) el.addEventListener("input", sync);
  row.querySelector(".icon-x").addEventListener("click", () => row.remove());
  ui.people.append(row);
  sync();
  return row;
}

function serializePeople() {
  return [...ui.people.querySelectorAll(".person")]
    .map((row) => {
      const login = row.querySelector(".p-login").value.trim().replace(/^@/, "");
      const name = row.querySelector(".p-name").value.trim();
      return login ? `${login} = ${name || login} ${row.querySelector(".p-color").value}` : "";
    })
    .filter(Boolean)
    .join("\n");
}

$("add-person").addEventListener("click", () => addPersonRow().querySelector(".p-login").focus());

// --- Your own highlights: one row per rule; stored as [{ match, text, color }] -----------------------

const RULE_COLORS = ["#8b5cf6", "#0ea5e9", "#14b8a6", "#eab308", "#ec4899", "#64748b"];

function addRuleRow(rule = {}) {
  const row = $("rule-tpl").content.firstElementChild.cloneNode(true);
  const match = row.querySelector(".r-match");
  const text = row.querySelector(".r-text");
  const color = row.querySelector(".r-color");
  const preview = row.querySelector(".chip-preview");
  match.value = rule.match || "";
  text.value = rule.text || "";
  color.value = rule.color || RULE_COLORS[ui.rules.children.length % RULE_COLORS.length];
  const sync = () => {
    paintSwatch(color);
    row.style.setProperty("--swatch", color.value);
    const m = match.value.trim();
    preview.textContent = text.value.trim() || (m.includes("=") ? m.split("=").slice(1).join("=").trim() : m) || "Tag";
  };
  for (const el of [match, text, color]) el.addEventListener("input", sync);
  row.querySelector(".icon-x").addEventListener("click", () => row.remove());
  ui.rules.append(row);
  sync();
  return row;
}

function serializeRules() {
  return [...ui.rules.querySelectorAll(".rule")]
    .map((row) => ({
      match: row.querySelector(".r-match").value.trim(),
      text: row.querySelector(".r-text").value.trim(),
      color: row.querySelector(".r-color").value,
    }))
    .filter((r) => r.match);
}

$("add-rule").addEventListener("click", () => addRuleRow().querySelector(".r-match").focus());

// --- Dropdowns: names and values the board uses, so they are picked instead of typed ----------------

let board = null; // { labels, fields: { name: [values] }, repos, logins }
let boardLoading = null;

function fillList(id, values) {
  $(id).replaceChildren(...values.map((v) => {
    const o = document.createElement("option");
    o.value = v;
    return o;
  }));
}

// Values of a field by name, ignoring case; the status and priority lists follow their field name boxes.
const valuesOf = (name) => {
  const key = Object.keys(board?.fields || {}).find((k) => k.toLowerCase() === String(name).trim().toLowerCase());
  return key ? board.fields[key] : [];
};

function fillLists() {
  if (!board) return;
  fillList("field-options", Object.keys(board.fields).sort());
  fillList("status-options", valuesOf(ui.field.value || DEFAULTS.field));
  fillList("priority-options", valuesOf(ui.priorityField.value));
  fillList("label-options", board.labels);
  fillList("repo-options", board.repos.map((r) => shortRepo(r, ui.org.value.trim())));
  fillList("login-options", board.logins);
  fillList("rule-options", [...Object.entries(board.fields).flatMap(([f, vals]) => vals.map((v) => `${f} = ${v}`)), ...board.labels]);
}

// Loaded the first time any box with a dropdown gets focus. An empty answer (no token or board yet) is asked again later.
function loadBoard() {
  if (board || boardLoading) return;
  boardLoading = api.runtime.sendMessage({ type: "suggestions" }).catch(() => null).then((res) => {
    boardLoading = null;
    if (!res || (!res.labels?.length && !Object.keys(res.fields || {}).length)) return;
    board = res;
    fillLists();
  });
}

document.addEventListener("focusin", (e) => { if (e.target.matches?.("input[list]")) loadBoard(); });
for (const el of [ui.field, ui.priorityField, ui.org]) el.addEventListener("input", fillLists);
api.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.token || changes.project)) board = null;
});

// --- Load, save, reset ----------------------------------------------------------------------------

function fill(s) {
  ui.token.value = s.token || "";
  const [org = "", board = ""] = String(s.project || DEFAULTS.project).split("/");
  ui.org.value = org;
  ui.board.value = board;

  let repos = splitList(s.hiddenRepos ?? DEFAULTS.hiddenRepos);
  let extra = s.basketExtra ?? DEFAULTS.basketExtra;
  if (s.hiddenRepos === undefined && s.basketFilter !== undefined) ({ repos, extra } = splitLegacyFilter(s.basketFilter));
  repoTags.set(repos.map((r) => shortRepo(r, org)));
  ui.extraFilter.value = extra;

  statusTags.set(splitList(s.statuses ?? DEFAULTS.statuses));
  ui.field.value = s.field || DEFAULTS.field;

  ui.people.replaceChildren();
  for (const person of parsePeople(s.names ?? DEFAULTS.names)) addPersonRow(person);
  ui.rules.replaceChildren();
  for (const rule of Array.isArray(s.highlights) ? s.highlights : DEFAULTS.highlights) addRuleRow(rule);

  ui.customerOn.checked = s.customerOn ?? DEFAULTS.customerOn;
  ui.criticalOn.checked = s.criticalOn ?? DEFAULTS.criticalOn;
  ui.customerColor.value = s.customerColor || DEFAULTS.customerColor;
  ui.criticalColor.value = s.criticalColor || DEFAULTS.criticalColor;
  for (const k of ["customerField", "customerLabel", "priorityField", "criticalPriority"]) ui[k].value = s[k] ?? DEFAULTS[k];
  syncHighlights();
}

$("save").addEventListener("click", async () => {
  const org = ui.org.value.trim();
  const board = ui.board.value.trim();
  if (!/^[A-Za-z0-9-]+$/.test(org)) return say(ui.saveResult, "Add the organization, for example acme.", false);
  if (!/^\d+$/.test(board)) return say(ui.saveResult, "The board number is the number at the end of the board link, for example 15.", false);
  const statuses = statusTags.get();
  if (!statuses.length) return say(ui.saveResult, "Add at least one status.", false);

  await api.storage.local.set({
    token: ui.token.value.trim(),
    project: `${org}/${board}`,
    hiddenRepos: repoTags.get().map((r) => fullRepo(r, org)).join(", "),
    basketExtra: ui.extraFilter.value.trim(),
    statuses: statuses.join(", "),
    field: ui.field.value.trim() || DEFAULTS.field,
    names: serializePeople(),
    customerOn: ui.customerOn.checked,
    criticalOn: ui.criticalOn.checked,
    customerColor: ui.customerColor.value,
    criticalColor: ui.criticalColor.value,
    customerField: ui.customerField.value.trim(),
    customerLabel: ui.customerLabel.value.trim(),
    priorityField: ui.priorityField.value.trim(),
    criticalPriority: ui.criticalPriority.value.trim(),
    highlights: serializeRules(),
  });
  await api.storage.local.remove("basketFilter");
  say(ui.saveResult, ui.token.value.trim() ? "Saved. Reload the board to see it." : "Saved. Connect GitHub to see anything.", Boolean(ui.token.value.trim()));
});

$("reset").addEventListener("click", () => {
  fill({ token: ui.token.value });
  say(ui.saveResult, "Defaults restored. Save to keep them.", true);
});

// --- Token ----------------------------------------------------------------------------------------

$("reveal").addEventListener("click", (e) => {
  const show = ui.token.type === "password";
  ui.token.type = show ? "text" : "password";
  e.currentTarget.textContent = show ? "Hide" : "Show";
  e.currentTarget.setAttribute("aria-pressed", String(show));
});

$("test").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  say(ui.tokenResult, "Checking…", true);
  try {
    const res = await api.runtime.sendMessage({ type: "testToken", token: ui.token.value });
    if (res?.login) {
      // A working token is saved right away, so a forgotten Save cannot leave the extension disconnected.
      await api.storage.local.set({ token: ui.token.value.trim() });
      say(ui.tokenResult, `Connected as @${res.login}.`, true);
    } else {
      say(ui.tokenResult, res?.error || "That token did not work.", false);
    }
  } finally {
    btn.disabled = false;
  }
});

// --- Site access (Firefox grants host access separately from install) -----------------------------

async function checkSiteAccess() {
  if (!api.permissions?.contains) return;
  $("site-access").hidden = await api.permissions.contains({ origins: SITE_ORIGINS });
}

$("grant").addEventListener("click", async () => {
  await api.permissions.request({ origins: SITE_ORIGINS });
  checkSiteAccess();
});

// --- Start ----------------------------------------------------------------------------------------

$("version").textContent = `v${api.runtime.getManifest().version}`;
api.storage.local.get(KEYS).then(fill);
checkSiteAccess();
