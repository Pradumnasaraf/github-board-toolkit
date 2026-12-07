// Settings page. Shows friendly controls and stores the values the background script reads.
const api = typeof browser !== "undefined" && browser.runtime ? browser : chrome;

/* global QGT_DEFAULTS, QGT_LEGACY_KEYS, qgtLegacyRules, parseProjectLink, projectLink, looksLikeToken, matchChoice */
const DEFAULTS = QGT_DEFAULTS;
const KEYS = [
  "token", "field", "statuses", "project", "projectUrl", "hiddenRepos", "basketExtra", "basketFilter", "names",
  "highlights", ...QGT_LEGACY_KEYS,
  "badgesOn", "cardsOn", "coloursOn", "copyOn", "track", "watch", "activityWeights", "activityRecent", "others",
  "imagesOn", "imageStatuses", "images",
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
  projectLink: $("project-link"),
  extraFilter: $("extra-filter"),
  field: $("field"),
  people: $("people"),
  rules: $("rules"),
  badgesOn: $("badges-on"),
  cardsOn: $("cards-on"),
  coloursOn: $("colours-on"),
  copyOn: $("copy-on"),
  imagesOn: $("images-on"),
  images: $("images"),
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

// accept: turns a typed value into the one to keep, or null to leave it in the box (onReject says why).
// isBad: marks a saved chip that no longer fits, without removing it.
function tagInput(box, input, { normalize = (v) => v, accept = (v) => v, onReject = () => {}, isBad = () => "" } = {}) {
  let values = [];
  const render = () => {
    box.querySelectorAll(".tag").forEach((t) => t.remove());
    values.forEach((value, i) => {
      const tag = document.createElement("span");
      tag.className = "tag";
      const bad = isBad(value);
      if (bad) {
        tag.classList.add("bad");
        tag.title = bad;
      }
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
    const rejected = [];
    for (const typed of splitList(raw).map(normalize).filter(Boolean)) {
      const v = accept(typed);
      if (!v) rejected.push(typed);
      else if (!values.some((x) => x.toLowerCase() === v.toLowerCase())) values.push(v);
    }
    input.value = rejected.join(", ");
    onReject(rejected);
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
    refresh: render,
  };
}

// Statuses: once the board is loaded, only the field's real values are taken, in the board's spelling.
// Before that (or when the field has no list), anything typed is kept, as before.
const statusChoices = () => (boardState === "ready" ? statusValuesOf(ui.field.value || DEFAULTS.field) : []);
const statusTags = tagInput($("status-tags"), $("status-input"), {
  accept: (v) => matchChoice(v, statusChoices()),
  onReject: (bad) => say($("status-note"), bad.length ? `"${bad[0]}" is not a ${ui.field.value.trim() || DEFAULTS.field} value. Pick one from the list.` : "", false),
  isBad: (v) => (statusChoices().length && !matchChoice(v, statusChoices()) ? `Not a ${ui.field.value.trim() || DEFAULTS.field} value on your board.` : ""),
});
const imageStatusTags = tagInput($("image-status-tags"), $("image-status-input"), {
  accept: (v) => matchChoice(v, statusChoices()),
  onReject: (bad) => say($("image-status-note"), bad.length ? `"${bad[0]}" is not a ${ui.field.value.trim() || DEFAULTS.field} value. Pick one from the list.` : "", false),
  isBad: (v) => (statusChoices().length && !matchChoice(v, statusChoices()) ? `Not a ${ui.field.value.trim() || DEFAULTS.field} value on your board.` : ""),
});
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
const others = () => document.querySelector("input[name='others']:checked")?.value || DEFAULTS.others;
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

// --- Project: one box for the project link ---------------------------------------------------------
// A project link, a board view link, or "owner/number" all work. The line under the box says what was
// understood, with a link to open it.

const project = () => parseProjectLink(ui.projectLink.value);
const projectOwner = () => project()?.owner || "";

function showProject() {
  const node = $("project-result");
  const text = ui.projectLink.value.trim();
  const p = project();
  node.replaceChildren();
  node.classList.remove("ok", "err");
  if (!text) return;
  if (!p) return say(node, "Paste a link like github.com/orgs/acme/projects/7.", false);
  node.classList.add("ok");
  const open = document.createElement("a");
  open.href = projectLink(`${p.owner}/${p.number}`, p.kind ? text : savedProjectUrl);
  open.target = "_blank";
  open.rel = "noopener";
  open.textContent = "Open it";
  node.append(`✓ ${p.owner}, project ${p.number} · `, open);
}
let savedProjectUrl = "";
let guessedLink = ""; // the link shown for a saved project, when only "owner/number" was saved

// Once the board is read, its own link replaces a guessed one (a user's project is not under /orgs/).
function adoptProjectUrl() {
  const p = project();
  const real = parseProjectLink(board?.url);
  if (!guessedLink || ui.projectLink.value !== guessedLink || !real || !p) return;
  if (real.owner.toLowerCase() !== p.owner.toLowerCase() || real.number !== p.number) return;
  savedProjectUrl = projectLink(`${p.owner}/${p.number}`, board.url);
  ui.projectLink.value = guessedLink = savedProjectUrl;
  showProject();
}
ui.projectLink.addEventListener("input", showProject);
// A pasted link is tidied to the project's own link, so the box always shows the same thing.
ui.projectLink.addEventListener("change", () => {
  const p = project();
  if (p?.kind) ui.projectLink.value = projectLink(`${p.owner}/${p.number}`, ui.projectLink.value);
  showProject();
});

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

const SWITCHES = ["badgesOn", "cardsOn", "coloursOn", "copyOn", "imagesOn"];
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
ui.field.addEventListener("input", () => {
  updateTriggerLine();
  statusTags.refresh();
  imageStatusTags.refresh();
});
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

// --- Fix in image: one block per image ---------------------------------------------------------------
// Stored as [{ name, kind, repo, workflow, job, branch, fromRepo, fromWorkflow, fromJob }].

const IMAGE_FIELDS = ["name", "repo", "workflow", "job", "branch", "fromRepo", "fromWorkflow", "fromJob"];
const imageClass = (k) => `.i-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`; // fromRepo -> .i-from-repo

function addImageRow(image = {}) {
  const row = $("image-tpl").content.firstElementChild.cloneNode(true);
  for (const k of IMAGE_FIELDS) row.querySelector(imageClass(k)).value = typeof image[k] === "string" ? image[k] : "";
  const kind = row.querySelector(".i-kind");
  kind.value = image.kind === "pr" ? "pr" : "branch";
  const sync = () => row.classList.toggle("pr", kind.value === "pr");
  kind.addEventListener("change", sync);
  // A filled "takes code from" part starts open, so it is not hidden away.
  row.querySelector(".i-from").open = Boolean(image.fromRepo || image.fromWorkflow || image.fromJob);
  row.addEventListener("input", () => row.classList.remove("invalid"));
  row.querySelector(".icon-x").addEventListener("click", () => row.remove());
  ui.images.append(row);
  sync();
  return row;
}

function readImageRow(row) {
  const out = { kind: row.querySelector(".i-kind").value };
  for (const k of IMAGE_FIELDS) out[k] = row.querySelector(imageClass(k)).value.trim();
  out.repo = out.repo.replace(/^https?:\/\/github\.com\//, "").replace(/\/+$/, "");
  out.fromRepo = out.fromRepo.replace(/^https?:\/\/github\.com\//, "").replace(/\/+$/, "");
  out.workflow = out.workflow.replace(/^.*\.github\/workflows\//, "");
  out.fromWorkflow = out.fromWorkflow.replace(/^.*\.github\/workflows\//, "");
  if (out.kind === "pr") Object.assign(out, { branch: "", fromRepo: "", fromWorkflow: "", fromJob: "" });
  return out;
}

// A row counts as finished with a repository (owner/name), a workflow and a job, plus a branch for a
// branch image. Rows with nothing typed are dropped on Save.
function imageRowProblem(img) {
  if (!IMAGE_FIELDS.some((k) => img[k])) return "";
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(img.repo)) return "Use owner/name for the repository.";
  if (!img.workflow || !img.job) return "Add the workflow file and the job.";
  if (img.kind === "branch" && !img.branch) return "Add the branch.";
  const from = [img.fromRepo, img.fromWorkflow, img.fromJob];
  if (from.some(Boolean) && !(from.every(Boolean) && /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(img.fromRepo))) return "Finish the other repository, or clear it.";
  return "";
}

function serializeImages() {
  return [...ui.images.querySelectorAll(".image")].map(readImageRow).filter((img) => IMAGE_FIELDS.some((k) => img[k]));
}

$("add-image").addEventListener("click", () => addImageRow().querySelector(".i-name").focus());

// --- Dropdowns: names and values the board uses, so they are picked instead of typed ----------------
// Any input with data-options="<kind>" gets a dropdown. One list element is reused for all of them.

let board = null; // { labels, fields: { name: [values] }, fieldTypes, boardStatus, repos, logins, people }
let boardState = "idle"; // idle | loading | ready | empty | error
let boardError = "";
let boardGen = 0; // bumped when the token or project changes, so an older answer is dropped

function loadBoard() {
  if (boardState === "loading" || boardState === "ready") return;
  boardState = "loading";
  const gen = boardGen;
  api.runtime.sendMessage({ type: "suggestions" }).catch(() => null).then((res) => {
    if (gen !== boardGen) return;
    board = res || null;
    boardError = res?.error || "";
    boardState = res?.error ? "error" : res && (res.labels?.length || Object.keys(res.fields || {}).length || res.boardStatus) ? "ready" : "empty";
    ui.rules.querySelectorAll(".rule").forEach((row) => row.refreshRule?.());
    statusTags.refresh();
    imageStatusTags.refresh();
    adoptProjectUrl();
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
  repo: () => board.repos.map((r) => shortRepo(r, projectOwner())),
  fullrepo: () => board.repos,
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
  if (area !== "local" || !(changes.token || changes.project)) return;
  const waiting = boardState === "loading" || Boolean(openBox);
  boardGen++;
  boardState = "idle";
  // A new token, or a dropdown already waiting for the board: read it again now, once.
  if (ui.token.value.trim() && (changes.token || waiting)) loadBoard();
  if (openBox) render();
});

// --- Sketches: a small drawing of a board card beside each feature -----------------------------------
// Each one shows where the feature appears, follows the settings as they change, and fades when the
// feature is off. Built from plain elements in the theme colours, so light and dark mode just work.

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

// The board's own copy icon (same paths as COPY_PATHS in src/content/board-badges.js).
const COPY_PATHS = ["M5.5 5.5V3.25c0-.97.78-1.75 1.75-1.75h5.5c.97 0 1.75.78 1.75 1.75v5.5c0 .97-.78 1.75-1.75 1.75H10.5", "M3.25 5.5h5.5c.97 0 1.75.78 1.75 1.75v5.5c0 .97-.78 1.75-1.75 1.75h-5.5c-.97 0-1.75-.78-1.75-1.75v-5.5c0-.97.78-1.75 1.75-1.75Z"];
function copyIcon() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "sk-copy");
  svg.setAttribute("viewBox", "0 0 16 16");
  for (const d of COPY_PATHS) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

function sketchCard({ line = [], border = "", copy = false } = {}) {
  const card = el("div", "sk-card");
  if (border) {
    card.classList.add("sk-border");
    card.style.setProperty("--sk-border", border);
  }
  const top = el("div", "sk-top");
  top.append(el("span", "sk-ref", "web #12"));
  if (copy) top.append(copyIcon());
  top.append(el("span", "sk-avatar"));
  card.append(top);
  if (line.length) {
    const l = el("div", "sk-line");
    l.append(...line);
    card.append(l);
  }
  card.append(el("div", "sk-title"), el("div", "sk-title short"));
  return card;
}

// The person shown: the first one under Names and colours, else whoever is connected.
function firstPerson() {
  const row = ui.people.querySelector(".person");
  const login = row?.querySelector(".p-login").value.trim();
  if (login) return { name: row.querySelector(".p-name").value.trim() || login, color: row.querySelector(".p-color").value };
  if (connected?.login) return { name: (connected.name || connected.login).split(" ")[0], color: autoColor(connected.login) };
  return { name: "Sam", color: AUTO_COLORS[0] };
}

function personBadge() {
  if (track() === "activity") {
    const stack = el("span", "sk-badge sk-stack");
    for (const c of AUTO_COLORS.slice(0, 3)) {
      const dot = el("span", "sk-dot");
      dot.style.setProperty("--sk-dot", c);
      stack.append(dot);
    }
    return stack;
  }
  const p = firstPerson();
  const b = el("span", "sk-badge sk-person");
  b.style.setProperty("--sk-person", p.color);
  const dot = el("span", "sk-dot");
  dot.style.setProperty("--sk-dot", "rgba(255,255,255,.85)");
  b.append(dot, el("span", "", p.name));
  return b;
}

// The first card colour rule, or an example while there is none.
function firstRule() {
  const row = ui.rules.querySelector(".rule");
  if (!row) return { text: "Bug", color: "#dc2626" };
  return { text: row.querySelector(".chip-preview").textContent || "Tag", color: row.querySelector(".r-color").value };
}

function updateSketches() {
  const sketches = {
    badges: () => [sketchCard({ line: [personBadge()] })],
    colours: () => {
      const r = firstRule();
      const t = el("span", "sk-tag", r.text);
      t.style.setProperty("--sk-tag", r.color);
      return [sketchCard({ line: [t], border: r.color })];
    },
    copy: () => [sketchCard({ copy: true })],
    images: () => {
      const name = ui.images.querySelector(".i-name")?.value.trim() || "develop";
      return [sketchCard({ line: [el("span", "sk-tag sk-image", `In ${name}`)] })];
    },
    cards: () => {
      const icon = el("div", "sk-toolbar");
      icon.append(el("span", "sk-icon"), el("span", "sk-count", "3"));
      const pop = el("div", "sk-popup");
      for (const w of ["", " short", " shorter"]) {
        const row = el("div", "sk-row");
        row.append(el("span", "sk-avatar"), el("span", `sk-title${w}`));
        pop.append(row);
      }
      return [icon, pop];
    },
  };
  const switches = { badges: "badgesOn", colours: "coloursOn", copy: "copyOn", cards: "cardsOn", images: "imagesOn" };
  for (const [key, make] of Object.entries(sketches)) {
    const fig = $(`sketch-${key}`);
    fig.replaceChildren(...make());
    fig.classList.toggle("off", !ui[switches[key]].checked);
  }
}
// Any edit on the page can change a sketch; redrawing five small drawings is cheap.
for (const type of ["input", "change", "click"]) document.addEventListener(type, () => requestAnimationFrame(updateSketches));

// --- Load, save, reset ----------------------------------------------------------------------------

function fill(s) {
  ui.token.value = s.token || "";
  const [org = ""] = String(s.project || DEFAULTS.project).split("/");
  savedProjectUrl = s.projectUrl || "";
  ui.projectLink.value = guessedLink = projectLink(s.project || DEFAULTS.project, savedProjectUrl);
  showProject();

  let repos = splitList(s.hiddenRepos ?? DEFAULTS.hiddenRepos);
  let extra = s.basketExtra ?? DEFAULTS.basketExtra;
  if (s.hiddenRepos === undefined && s.basketFilter !== undefined) ({ repos, extra } = splitLegacyFilter(s.basketFilter));
  repoTags.set(repos.map((r) => shortRepo(r, org)));
  ui.extraFilter.value = extra;

  statusTags.set(splitList(s.statuses ?? DEFAULTS.statuses));
  watchTags.set(splitList(s.watch ?? DEFAULTS.watch));
  $((s.track ?? DEFAULTS.track) === "activity" ? "track-activity" : "track-field").checked = true;
  $(`others-${["fade", "hide"].includes(s.others) ? s.others : DEFAULTS.others}`).checked = true;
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
  imageStatusTags.set(splitList(s.imageStatuses ?? DEFAULTS.imageStatuses));
  ui.images.replaceChildren();
  for (const image of Array.isArray(s.images) ? s.images : DEFAULTS.images) {
    if (image && typeof image === "object") addImageRow(image);
  }
  for (const k of SWITCHES) ui[k].checked = s[k] ?? DEFAULTS[k];
  syncFeatures();
  updateSketches();
}

$("save").addEventListener("click", async () => {
  // Only what a switched-on feature uses is checked; a locked box can be left as it is.
  const p = project();
  const org = p?.owner || "";
  const number = p ? String(p.number) : "";
  const needsBoard = isOn("badgesOn", "cardsOn", "coloursOn", "imagesOn");
  if (needsBoard && !p) {
    ui.projectLink.focus();
    return say(ui.saveResult, ui.projectLink.value.trim() ? "That is not a project link. Copy it from the address bar of your project." : "Paste your project link.", false);
  }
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
  const imageStatuses = imageStatusTags.get();
  if (isOn("imagesOn")) {
    const rows = [...ui.images.querySelectorAll(".image")];
    const problems = rows.map((row) => imageRowProblem(readImageRow(row)));
    rows.forEach((row, i) => row.classList.toggle("invalid", Boolean(problems[i])));
    const bad = problems.findIndex(Boolean);
    if (bad >= 0) {
      rows[bad].querySelector(".i-repo").focus();
      return say(ui.saveResult, `Image in red: ${problems[bad]}`, false);
    }
    if (!imageStatuses.length) {
      $("image-status-input").focus();
      return say(ui.saveResult, "Add a status for Fix in image, or turn it off.", false);
    }
    if (!serializeImages().length) return say(ui.saveResult, "Add an image for Fix in image, or turn it off.", false);
  }

  await api.storage.local.set({
    token: ui.token.value.trim(),
    project: org && number ? `${org}/${number}` : "",
    projectUrl: p?.kind && ui.projectLink.value !== guessedLink ? projectLink(`${org}/${number}`, ui.projectLink.value) : savedProjectUrl,
    hiddenRepos: repoTags.get().map((r) => fullRepo(r, org)).join(", "),
    basketExtra: ui.extraFilter.value.trim(),
    statuses: statuses.join(", "),
    field: ui.field.value.trim() || DEFAULTS.field,
    track: track(),
    others: others(),
    watch: watch.join(", "),
    activityWeights: readWeights(),
    activityRecent: $("recent").checked,
    names: serializePeople(),
    highlights: serializeRules(),
    imageStatuses: imageStatuses.join(", "),
    images: serializeImages(),
    ...Object.fromEntries(SWITCHES.map((k) => [k, ui[k].checked])),
  });
  await api.storage.local.remove(["basketFilter", ...QGT_LEGACY_KEYS]);
  say(ui.saveResult, ui.token.value.trim() ? "Saved. Reload the board." : "Saved. Connect GitHub next.", Boolean(ui.token.value.trim()));
  // A token typed and saved without Connect: find out who it belongs to, for the connected card.
  if (ui.token.value.trim() && !$("token-form").hidden) connect({ quiet: true });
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

// Connected: a card with the GitHub picture and name instead of the token box. Who is connected is
// kept with the settings, so opening this page asks GitHub nothing. The token is checked again only
// when it changes, or when the board was told GitHub rejected it.
let connected = null; // { login, name } of the connected person, for the sketches
function showAccount(account, rejected = false) {
  const on = Boolean(account?.login && ui.token.value.trim());
  connected = on ? account : null;
  updateSketches();
  $("account").hidden = !on;
  $("token-form").hidden = on && !rejected;
  $("account").classList.toggle("rejected", on && rejected);
  if (!on) return;
  $("account-avatar").src = `https://github.com/${encodeURIComponent(account.login)}.png?size=80`;
  $("account-name").textContent = account.name || account.login;
  $("account-login").textContent = rejected ? `@${account.login} · GitHub rejected this token. Paste a new one.` : `@${account.login} · Connected`;
}

async function connect({ quiet = false } = {}) {
  const btn = $("test");
  btn.disabled = true;
  if (!quiet) say(ui.tokenResult, "Checking…", true);
  try {
    const res = await api.runtime.sendMessage({ type: "testToken", token: ui.token.value }).catch(() => ({ error: "The extension did not answer. Try again." }));
    if (res?.login) {
      // A working token is saved right away, so a forgotten Save cannot leave the extension disconnected.
      const account = { login: res.login, name: res.name || "" };
      await api.storage.local.set({ ...(quiet ? {} : { token: ui.token.value.trim() }), account });
      showAccount(account);
      say(ui.tokenResult, res.missing ? `This token cannot read projects. Add the ${res.missing} scope to it.` : "", false);
    } else if (!quiet) {
      say(ui.tokenResult, res?.error || "That token did not work.", false);
    } else if (res?.rejected) {
      // The saved token does not work: whoever was connected before is no longer.
      await api.storage.local.remove("account");
      showAccount(null);
    }
  } finally {
    btn.disabled = false;
  }
}

$("test").addEventListener("click", () => connect());
// Pasting something that is clearly a token connects straight away; one check, only on paste.
ui.token.addEventListener("paste", () => setTimeout(() => { if (looksLikeToken(ui.token.value)) connect(); }, 0));
// The saved token stays until a new one works, so leaving the box as it is changes nothing.
$("change-token").addEventListener("click", () => {
  $("token-form").hidden = false;
  ui.token.focus();
  ui.token.select();
});
$("disconnect").addEventListener("click", async () => {
  ui.token.value = "";
  await api.storage.local.set({ token: "" });
  await api.storage.local.remove("account");
  showAccount(null);
  say(ui.tokenResult, "Disconnected. The token is removed from this browser.", true);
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
api.storage.local.get([...KEYS, "account"]).then(async (s) => {
  fill(s);
  if (!s.token) return;
  loadBoard(); // start early so the dropdowns are ready by the first click
  const { tokenRejected } = (await api.storage.session?.get("tokenRejected").catch(() => ({}))) || {};
  // Connected before this page knew who: asked once, then kept.
  if (s.account?.login) showAccount(s.account, tokenRejected === s.token.trim().slice(-6));
  else connect({ quiet: true });
});
checkSiteAccess();
