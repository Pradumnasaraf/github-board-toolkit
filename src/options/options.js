// Settings page. Shows friendly controls and stores the values the background script reads.
const api = typeof browser !== "undefined" && browser.runtime ? browser : chrome;

/* global QGT_DEFAULTS, QGT_LEGACY_KEYS, qgtLegacyRules */
const DEFAULTS = QGT_DEFAULTS;
const KEYS = [
  "token", "field", "statuses", "project", "hiddenRepos", "basketExtra", "basketFilter", "names",
  "highlights", ...QGT_LEGACY_KEYS,
  "badgesOn", "cardsOn", "coloursOn", "copyOn", "track", "watch", "activityWeights", "activityRecent",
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
  badgesOn: $("badges-on"),
  cardsOn: $("cards-on"),
  coloursOn: $("colours-on"),
  copyOn: $("copy-on"),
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

// People to watch in activity mode: GitHub logins, a pasted @login or profile link is shortened.
const watchTags = tagInput($("watch-tags"), $("watch-input"), {
  normalize: (v) => v.replace(/^https?:\/\/github\.com\//, "").replace(/^@/, "").replace(/\/+$/, ""),
});

// What Who's on it shows: who set the field to a status, or which watched people worked on the issue.
const track = () => ($("track-activity").checked ? "activity" : "field");
function syncTrack() {
  $("field-mode").hidden = track() === "activity";
  $("activity-mode").hidden = track() !== "activity";
}
for (const id of ["track-field", "track-activity"]) $(id).addEventListener("change", syncTrack);

// Points per kind of action: one row each, Ignore (0), Normal (1) or Important (2).
const POINT_ROWS = [
  ["comments", "Comments"],
  ["move", "Moving the card between columns"],
  ["assign", "Assigning someone"],
  ["close", "Closing or reopening"],
  ["open", "Opening the issue"],
  ["labels", "Labels"],
  ["fields", "Other fields, like Release or Priority"],
];
for (const [key, text] of POINT_ROWS) {
  const row = document.createElement("div");
  row.className = "points-row";
  row.setAttribute("role", "radiogroup");
  row.setAttribute("aria-label", text);
  const name = document.createElement("span");
  name.textContent = text;
  row.append(name);
  for (const [value, label] of [[0, "Ignore"], [1, "Normal"], [2, "Important"]]) {
    const cell = document.createElement("label");
    const input = document.createElement("input");
    input.type = "radio";
    input.name = `points-${key}`;
    input.value = String(value);
    input.setAttribute("aria-label", `${text}: ${label}`);
    cell.append(input);
    row.append(cell);
  }
  $("points-rows").append(row);
}
const readWeights = () => Object.fromEntries(POINT_ROWS.map(([key]) => [key, Number(document.querySelector(`input[name="points-${key}"]:checked`)?.value ?? DEFAULTS.activityWeights[key])]));
function fillWeights(stored) {
  for (const [key] of POINT_ROWS) {
    const v = [0, 1, 2].includes(stored?.[key]) ? stored[key] : DEFAULTS.activityWeights[key];
    document.querySelector(`input[name="points-${key}"][value="${v}"]`).checked = true;
  }
}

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

// --- Feature switches ---------------------------------------------------------------------------------
// Each group of boxes lists the switches that use it (data-needs). With all of them off, the group is
// locked: dimmed, not clickable or focusable, and Save asks nothing of it. The field and statuses serve
// both badges and My cards, so they stay open while either is on.

const SWITCHES = ["badgesOn", "cardsOn", "coloursOn", "copyOn"];
const isOn = (...keys) => keys.some((k) => ui[k].checked);

function syncFeatures() {
  for (const body of document.querySelectorAll(".feature-body[data-needs]")) {
    const locked = !isOn(...body.dataset.needs.split(" "));
    body.inert = locked;
    body.classList.toggle("locked", locked);
  }
}
for (const k of SWITCHES) ui[k].addEventListener("input", syncFeatures);

// A colour swatch shows its colour through a CSS variable.
function paintSwatch(input) {
  input.closest(".swatch").style.setProperty("--swatch", input.value);
}

// --- People: one row per person; stored as "login = Name #colour" lines ----------------------------

function parsePeople(raw) {
  const out = [];
  for (const line of String(raw || "").split("\n")) {
    const m = line.match(/^\s*@?([A-Za-z0-9-]+)\s*[=:]\s*(.*?)\s*(#[0-9a-fA-F]{3,8})?\s*$/);
    if (m) out.push({ login: m[1], name: m[2], color: m[3] || "" });
  }
  return out;
}

// Same palette and hash as personColor in src/content/board-badges.js, so a preview matches the board.
const AUTO_COLORS = ["#a78bfa", "#fb923c", "#2dd4bf", "#facc15", "#f87171", "#818cf8", "#4ade80"];
function autoColor(login) {
  let h = 0;
  for (const c of login.toLowerCase()) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return AUTO_COLORS[h % AUTO_COLORS.length];
}

// "A badge shows who set Status to In progress or Review."
function updateTriggerLine() {
  const field = ui.field.value.trim() || DEFAULTS.field;
  const statuses = [...$("status-tags").querySelectorAll(".tag > span:first-child")].map((t) => t.textContent);
  const list = statuses.length > 1 ? `${statuses.slice(0, -1).join(", ")} or ${statuses[statuses.length - 1]}` : statuses[0] || "a status";
  $("trigger-line").textContent = `A badge shows who set ${field} to ${list}.`;
}
ui.field.addEventListener("input", updateTriggerLine);
new MutationObserver(updateTriggerLine).observe($("status-tags"), { childList: true });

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
  // A new row starts from what the board already shows for that person: their GitHub first name and
  // automatic colour. Anything typed or picked by hand is kept.
  let colorTouched = Boolean(person.color);
  color.addEventListener("input", () => { colorTouched = true; });
  login.addEventListener("input", () => {
    const l = login.value.trim().replace(/^@/, "");
    if (!colorTouched && l) color.value = autoColor(l);
    const p = board?.people?.find((x) => x.login.toLowerCase() === l.toLowerCase());
    if (p?.name && !name.value.trim()) name.value = p.name;
    sync();
  });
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

// --- Card colour rules: [{ target, op, value, text, color, showValue }] ----------------------------------

const RULE_COLORS = ["#0ea5e9", "#14b8a6", "#eab308", "#ec4899", "#22c55e", "#64748b"];

// A new rule takes the first colour no other rule uses.
function freeRuleColor() {
  const used = new Set([...ui.rules.querySelectorAll(".r-color")].map((c) => c.value.toLowerCase()));
  return RULE_COLORS.find((c) => !used.has(c)) || RULE_COLORS[ui.rules.children.length % RULE_COLORS.length];
}

// What the first box points at decides the rest of the row:
// - a label or a fixed-choice field: "is" / "is not" and a value picked from its choices;
// - a free-text field (like Customer): "has any value", or "is" with a typed value (no list to pick from);
// - unknown (board not loaded yet, or typed by hand): every way to match, so nothing is lost.
// "starts" only appears on a rule converted from the old P0 setting, until it becomes a plain value.
const OP_LABELS = { is: "is", not: "is not", starts: "starts with", any: "has any value" };

function targetKind(name) {
  const t = String(name).trim().toLowerCase();
  if (!t) return "empty";
  if (t === "label") return "label";
  if (boardState !== "ready") return "unknown";
  const key = Object.keys(board.fieldTypes || {}).find((k) => k.toLowerCase() === t);
  return key ? board.fieldTypes[key] : "unknown";
}

function opsFor(kind, current) {
  const ops = kind === "text" ? ["any", "is"] : kind === "label" || kind === "select" ? ["is", "not"] : ["is", "not", "any"];
  if (current === "starts") ops.push("starts");
  return ops;
}

function addRuleRow(rule = {}) {
  const row = $("rule-tpl").content.firstElementChild.cloneNode(true);
  const target = row.querySelector(".r-target");
  const op = row.querySelector(".r-op");
  const value = row.querySelector(".r-value");
  const text = row.querySelector(".r-text");
  const color = row.querySelector(".r-color");
  const preview = row.querySelector(".chip-preview");
  const show = row.querySelector(".r-show-value");
  target.value = rule.target || "";
  value.value = rule.value || "";
  text.value = rule.text || "";
  color.value = rule.color || freeRuleColor();
  let wanted = OP_LABELS[rule.op] ? rule.op : "is";
  // "Show value" follows the way to match until it is ticked or unticked by hand.
  let showTouched = typeof rule.showValue === "boolean";
  show.checked = showTouched ? rule.showValue : wanted === "any";

  const sync = () => {
    paintSwatch(color);
    row.style.setProperty("--swatch", color.value);
    // "Has any value" needs no value box; the match box takes its place.
    const any = op.value === "any";
    row.classList.toggle("any", any);
    value.disabled = any;
    if (any) value.value = "";
    const v = value.value.trim();
    const base = text.value.trim() || (any ? target.value.trim() : op.value === "not" && v ? `Not ${v}` : v);
    // Show value is only for free-text fields, where the value is typed rather than picked.
    // Before the board loads (kind unknown) a saved choice is kept, just not shown.
    const kind = targetKind(target.value);
    row.querySelector(".r-show").hidden = kind !== "text" || op.value === "not";
    const withValue = show.checked && (kind === "text" || kind === "unknown") && op.value !== "not";
    preview.textContent = (withValue && base ? `${base} · ${any ? "…" : v || "…"}` : base) || "Tag";
  };

  // Rebuilds the middle box for what the first box points at, keeping the choice when it still fits.
  const refresh = () => {
    const kind = targetKind(target.value);
    // An old "Priority starts with P0" becomes "Priority is P0: Critical" once exactly one choice fits.
    if (wanted === "starts" && kind === "select" && value.value.trim()) {
      const hits = valuesOf(target.value).filter((x) => x.toLowerCase().startsWith(value.value.trim().toLowerCase()));
      if (hits.length === 1) {
        wanted = "is";
        value.value = hits[0];
      }
    }
    const ops = opsFor(kind, wanted);
    if (!ops.includes(wanted)) wanted = ops[0];
    op.replaceChildren(...ops.map((o) => {
      const opt = document.createElement("option");
      opt.value = o;
      opt.textContent = OP_LABELS[o];
      return opt;
    }));
    op.value = wanted;
    op.disabled = ops.length === 1;
    // Free-text values are typed, not picked: no list and no arrow on the value box.
    value.classList.toggle("plain", kind === "text");
    if (!showTouched) show.checked = wanted === "any";
    sync();
  };
  row.refreshRule = refresh;

  for (const el of [op, value, text, color]) el.addEventListener("input", sync);
  op.addEventListener("change", () => {
    wanted = op.value;
    if (!showTouched) show.checked = wanted === "any";
    sync();
  });
  show.addEventListener("change", () => {
    showTouched = true;
    sync();
  });
  target.addEventListener("input", () => {
    row.classList.remove("invalid");
    // Switching to another known label or field drops a value that does not belong to it. For a
    // free-text field, a value seen on the board for that field is kept; anything else goes.
    const kind = targetKind(target.value);
    if (kind !== "unknown" && kind !== "empty" && value.value.trim()) {
      const options = kind === "label" ? board.labels : valuesOf(target.value);
      if (!options.some((x) => x.toLowerCase() === value.value.trim().toLowerCase())) value.value = "";
    }
    refresh();
  });
  value.addEventListener("input", () => row.classList.remove("invalid"));
  row.querySelector(".icon-x").addEventListener("click", () => row.remove());
  ui.rules.append(row);
  refresh();
  return row;
}

// Rows with only one of the two boxes filled are unfinished; Save points at them instead of dropping them.
function unfinishedRules() {
  const bad = [...ui.rules.querySelectorAll(".rule")].filter((row) => {
    const t = row.querySelector(".r-target").value.trim();
    const v = row.querySelector(".r-value").value.trim();
    const any = row.querySelector(".r-op").value === "any";
    return any ? !t : Boolean(t) !== Boolean(v);
  });
  ui.rules.querySelectorAll(".rule").forEach((row) => row.classList.toggle("invalid", bad.includes(row)));
  return bad;
}

function serializeRules() {
  return [...ui.rules.querySelectorAll(".rule")]
    .map((row) => ({
      target: row.querySelector(".r-target").value.trim(),
      op: row.querySelector(".r-op").value,
      value: row.querySelector(".r-value").value.trim(),
      text: row.querySelector(".r-text").value.trim(),
      color: row.querySelector(".r-color").value,
      showValue: ["text", "unknown"].includes(targetKind(row.querySelector(".r-target").value)) && row.querySelector(".r-show-value").checked,
    }))
    // Unfinished rows are kept, so a rule left half done while Card colours is off is not lost.
    // The background script skips them until they are finished.
    .filter((r) => r.target || r.value);
}

$("add-rule").addEventListener("click", () => addRuleRow().querySelector(".r-target").focus());

// --- Dropdowns: names and values the board uses, so they are picked instead of typed ----------------
// Any input with data-options="<kind>" gets a dropdown. One list element is reused for all of them.

let board = null; // { labels, fields: { name: [values] }, fieldTypes, boardStatus, repos, logins, people }
let boardState = "idle"; // idle | loading | ready | empty | error
let boardError = "";

function loadBoard() {
  if (boardState === "loading" || boardState === "ready") return;
  boardState = "loading";
  api.runtime.sendMessage({ type: "suggestions" }).catch(() => null).then((res) => {
    board = res || null;
    boardError = res?.error || "";
    boardState = res?.error ? "error" : res && (res.labels?.length || Object.keys(res.fields || {}).length || res.boardStatus) ? "ready" : "empty";
    ui.rules.querySelectorAll(".rule").forEach((row) => row.refreshRule?.());
    if (openBox) render();
  });
}

const valuesOf = (name) => {
  const key = Object.keys(board?.fields || {}).find((k) => k.toLowerCase() === String(name).trim().toLowerCase());
  return key ? board.fields[key] : [];
};

// The status field can also be the board's own Status column.
const statusValuesOf = (name) => {
  const own = board?.boardStatus;
  if (own && own.name.toLowerCase() === String(name).trim().toLowerCase()) return own.values;
  return valuesOf(name);
};

const OPTIONS = {
  field: () => [...new Set([...(board.boardStatus ? [board.boardStatus.name] : []), ...Object.keys(board.fields).sort()])],
  status: () => statusValuesOf(ui.field.value || DEFAULTS.field),
  label: () => board.labels,
  repo: () => board.repos.map((r) => shortRepo(r, ui.org.value.trim())),
  login: () => board.logins,
  // A rule's first box: labels or any field. Its value box then lists only what that choice holds.
  target: () => ["Label", ...Object.keys(board.fields).sort()],
  value: () => {
    const t = openBox.closest(".rule")?.querySelector(".r-target").value.trim() || "";
    if (t.toLowerCase() === "label") return board.labels;
    return board.fieldTypes?.[Object.keys(board.fields).find((k) => k.toLowerCase() === t.toLowerCase())] === "text" ? [] : valuesOf(t);
  },
};

const list = $("suggest");
let openBox = null; // the input the dropdown belongs to
let active = -1;
let shown = [];

function place() {
  const r = openBox.getBoundingClientRect();
  list.style.left = `${r.left + window.scrollX}px`;
  list.style.top = `${r.bottom + window.scrollY + 4}px`;
  list.style.width = `${Math.max(r.width, 220)}px`;
}

function note(text) {
  const li = document.createElement("li");
  li.className = "suggest-note";
  li.textContent = text;
  return li;
}

function render() {
  if (!openBox) return;
  const kind = openBox.dataset.options;
  list.replaceChildren();
  shown = [];
  if (boardState === "loading" || boardState === "idle") list.append(note("Loading from your project…"));
  else if (boardState === "error") list.append(note(`Could not load choices: ${boardError}`));
  else if (boardState === "empty") list.append(note("Connect GitHub and save your project first."));
  else {
    // Chips already in a status or repository box are not offered again.
    const taken = new Set([...(openBox.closest(".tags")?.querySelectorAll(".tag > span:first-child") || [])].map((t) => t.textContent.toLowerCase()));
    const all = (OPTIONS[kind]?.() || []).filter((v) => !taken.has(v.toLowerCase()));
    const q = openBox.value.trim().toLowerCase();
    // A box that already holds an exact choice shows the full list, so it is easy to switch.
    shown = all.some((v) => v.toLowerCase() === q) ? all : all.filter((v) => v.toLowerCase().includes(q));
    shown = shown.slice(0, 200);
    const needsTarget = kind === "value" && !openBox.closest(".rule")?.querySelector(".r-target").value.trim();
    if (needsTarget) list.append(note("Pick a label or field first."));
    else if (!shown.length) list.append(note(all.length ? "No match. You can type your own." : "Nothing in your project yet."));
    shown.forEach((v, i) => {
      const li = document.createElement("li");
      li.id = `suggest-${i}`;
      li.className = "suggest-item";
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", String(i === active));
      li.textContent = v;
      li.addEventListener("mousedown", (e) => {
        e.preventDefault(); // keep focus in the box
        pick(v);
      });
      list.append(li);
    });
  }
  if (active >= shown.length) active = shown.length - 1;
  openBox.setAttribute("aria-activedescendant", active >= 0 ? `suggest-${active}` : "");
  list.querySelector(`#suggest-${active}`)?.scrollIntoView({ block: "nearest" });
  place();
  list.hidden = false;
}

function show(input) {
  openBox = input;
  active = -1;
  input.setAttribute("aria-expanded", "true");
  loadBoard();
  render();
}

function hide() {
  if (!openBox) return;
  openBox.setAttribute("aria-expanded", "false");
  openBox.removeAttribute("aria-activedescendant");
  openBox = null;
  list.hidden = true;
}

// Fills the box and tells its listeners. Status and repository boxes turn the value into a chip right away.
function pick(value) {
  const input = openBox;
  hide();
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  if (input.closest(".tags")) input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
}

function prepare(input) {
  if (input.dataset.combo) return;
  input.dataset.combo = "1";
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-controls", "suggest");
  input.setAttribute("aria-expanded", "false");
}

document.addEventListener("focusin", (e) => {
  const input = e.target.closest?.("input[data-options]:not(.plain)");
  if (!input) return;
  prepare(input);
  show(input);
});
document.addEventListener("focusout", (e) => { if (e.target === openBox) hide(); });
document.addEventListener("click", (e) => { if (e.target.matches?.("input[data-options]:not(.plain)") && !openBox) show(e.target); });
document.addEventListener("input", (e) => {
  if (e.target !== openBox) return;
  active = -1;
  render();
});
// Capture phase, so arrow keys and Enter reach the dropdown before the box's own handlers.
document.addEventListener("keydown", (e) => {
  if (!e.isTrusted || !e.target.matches?.("input[data-options]:not(.plain)")) return;
  if (!openBox) {
    if (e.key === "ArrowDown") show(e.target);
    return;
  }
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (shown.length) active = (active + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length;
    render();
  } else if (e.key === "Enter" && active >= 0) {
    e.preventDefault();
    e.stopImmediatePropagation();
    pick(shown[active]);
  } else if (e.key === "Escape") {
    e.preventDefault();
    hide();
  } else if (e.key === "Tab") {
    hide();
  }
}, true);
window.addEventListener("resize", () => openBox && place());
api.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.token || changes.project)) boardState = "idle";
});

// --- Load, save, reset ----------------------------------------------------------------------------

function fill(s) {
  ui.token.value = s.token || "";
  const [org = "", number = ""] = String(s.project || DEFAULTS.project).split("/");
  ui.org.value = org;
  ui.board.value = number;

  let repos = splitList(s.hiddenRepos ?? DEFAULTS.hiddenRepos);
  let extra = s.basketExtra ?? DEFAULTS.basketExtra;
  if (s.hiddenRepos === undefined && s.basketFilter !== undefined) ({ repos, extra } = splitLegacyFilter(s.basketFilter));
  repoTags.set(repos.map((r) => shortRepo(r, org)));
  ui.extraFilter.value = extra;

  statusTags.set(splitList(s.statuses ?? DEFAULTS.statuses));
  watchTags.set(splitList(s.watch ?? DEFAULTS.watch));
  $((s.track ?? DEFAULTS.track) === "activity" ? "track-activity" : "track-field").checked = true;
  syncTrack();
  fillWeights(s.activityWeights);
  $("recent").checked = (s.activityRecent ?? DEFAULTS.activityRecent) === true;
  ui.field.value = s.field || DEFAULTS.field;

  ui.people.replaceChildren();
  for (const person of parsePeople(s.names ?? DEFAULTS.names)) addPersonRow(person);
  ui.rules.replaceChildren();
  // Old fixed Customer and P0 settings show up as the first rules; Save stores them as rules.
  for (const rule of [...qgtLegacyRules(s), ...(Array.isArray(s.highlights) ? s.highlights : DEFAULTS.highlights)]) {
    if (rule && typeof rule === "object") addRuleRow(rule);
  }
  updateTriggerLine();
  for (const k of SWITCHES) ui[k].checked = s[k] ?? DEFAULTS[k];
  syncFeatures();
}

$("save").addEventListener("click", async () => {
  // Only what a switched-on feature uses is checked; a locked box can be left as it is.
  const org = ui.org.value.trim();
  const number = ui.board.value.trim();
  const needsBoard = isOn("badgesOn", "cardsOn", "coloursOn");
  if (needsBoard && !/^[A-Za-z0-9-]+$/.test(org)) return say(ui.saveResult, "Add the organization.", false);
  if (needsBoard && !/^\d+$/.test(number)) return say(ui.saveResult, "Add the project number: the number after /projects/ in the project link.", false);
  // Statuses are needed only by the features that use them: badges and My cards.
  const statuses = statusTags.get();
  const watch = watchTags.get();
  const activity = track() === "activity";
  if (activity && !watch.length && isOn("badgesOn", "cardsOn")) {
    $("watch-input").focus();
    return say(ui.saveResult, "Add a person to watch, or pick Who set the status.", false);
  }
  const badLogin = activity && watch.find((l) => !/^[A-Za-z0-9-]+$/.test(l));
  if (badLogin) {
    $("watch-input").focus();
    return say(ui.saveResult, `"${badLogin}" is not a GitHub login. Use the login, like octocat.`, false);
  }
  if (activity && !Object.values(readWeights()).some((v) => v > 0) && isOn("badgesOn", "cardsOn")) {
    return say(ui.saveResult, "Give at least one thing points, or nobody can show.", false);
  }
  if (!activity && !statuses.length && isOn("badgesOn", "cardsOn")) {
    $("status-input").focus();
    return say(ui.saveResult, "Add a status, or turn off Who's on it and My cards.", false);
  }
  const unfinished = isOn("coloursOn") ? unfinishedRules() : [];
  if (unfinished.length) {
    unfinished[0].querySelector(unfinished[0].querySelector(".r-target").value.trim() ? ".r-value" : ".r-target").focus();
    return say(ui.saveResult, "Finish or remove the rule in red.", false);
  }

  await api.storage.local.set({
    token: ui.token.value.trim(),
    project: org && number ? `${org}/${number}` : "",
    hiddenRepos: repoTags.get().map((r) => fullRepo(r, org)).join(", "),
    basketExtra: ui.extraFilter.value.trim(),
    statuses: statuses.join(", "),
    field: ui.field.value.trim() || DEFAULTS.field,
    track: track(),
    watch: watch.join(", "),
    activityWeights: readWeights(),
    activityRecent: $("recent").checked,
    names: serializePeople(),
    highlights: serializeRules(),
    ...Object.fromEntries(SWITCHES.map((k) => [k, ui[k].checked])),
  });
  await api.storage.local.remove(["basketFilter", ...QGT_LEGACY_KEYS]);
  say(ui.saveResult, ui.token.value.trim() ? "Saved. Reload the board." : "Saved. Connect GitHub next.", Boolean(ui.token.value.trim()));
});

$("reset").addEventListener("click", () => {
  fill({ token: ui.token.value });
  say(ui.saveResult, "Defaults back. Save to keep them.", true);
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
api.storage.local.get(KEYS).then((s) => {
  fill(s);
  if (s.token) loadBoard(); // start early so the dropdowns are ready by the first click
});
checkSiteAccess();
