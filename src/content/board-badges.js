// Finds project board cards, asks the background script about them, and draws the person badge,
// the card colour tags and border, and the copy button.
const api = typeof browser !== "undefined" && browser.runtime ? browser : chrome;
const ISSUE_RE = /github\.com\/([^/]+)\/([^/]+)\/issues\/(\d+)(?:$|[?#])/;
let timer = null;
let waitingSince = 0;
let drawn = false;
let scanning = false;
let rescan = false;
let failures = 0;

function notice(text) {
  let n = document.getElementById("qgt-notice");
  if (!text) return n?.remove();
  if (!n) {
    n = document.createElement("button");
    n.id = "qgt-notice";
    n.type = "button";
    n.title = "Open the extension settings";
    n.addEventListener("click", () => api.runtime.sendMessage({ type: "openOptions" }).catch(() => {}));
    document.body.appendChild(n);
  }
  n.textContent = `GitHub Board Toolkit: ${text}`;
}

function cardInfo(card) {
  for (const a of card.querySelectorAll("a[href]")) {
    const m = a.href.match(ISSUE_RE);
    if (!m) continue;
    const label = [...card.querySelectorAll("span")].find((e) => !e.children.length && /^\S+ #\d+$/.test(e.textContent.trim()));
    return { key: `${m[1]}/${m[2]}#${m[3]}`, anchor: label || a, link: a };
  }
  return null;
}

// Colours for people without one in the settings; the same login always gets the same colour.
const PALETTE = ["#a78bfa", "#fb923c", "#2dd4bf", "#facc15", "#f87171", "#818cf8", "#4ade80"];

function personColor(login, names) {
  const set = names[login.toLowerCase()]?.color;
  if (set) return set;
  let h = 0;
  for (const c of login.toLowerCase()) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

// Dark text on light person colours (yellow, green), white on the rest, so names stay readable.
function textOn(hex) {
  const m = String(hex).match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return "#fff";
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.35 ? "#1f2328" : "#fff";
}

// The top row of a board card ("repo #123" + avatar) is the highest ancestor of the label that does
// not also contain the title link. Our line goes right after it, however deeply GitHub nests the card.
function topRow(card, anchor, link) {
  if (!card.matches("[data-board-card-id]") || !link || anchor === link || anchor.contains(link)) return null;
  let row = anchor;
  while (row.parentElement && row.parentElement !== card && !row.parentElement.contains(link)) row = row.parentElement;
  return row === anchor ? null : row;
}

function tag(text, color) {
  const t = document.createElement("span");
  t.className = "qgt-tag qgt-tag-rule";
  t.textContent = text;
  t.title = text;
  t.style.setProperty("--qgt-rule-tag", color);
  return t;
}

function ownerBadge(info, cls, who, color) {
  const b = document.createElement("span");
  b.className = `qgt-badge ${cls}`;
  b.style.setProperty("--qgt-person", color);
  b.style.setProperty("--qgt-person-text", textOn(color));
  b.title = `${info.status} · set by ${info.login} · ${new Date(info.at).toLocaleString()}`;
  const img = document.createElement("img");
  img.src = `https://github.com/${encodeURIComponent(info.login)}.png?size=32`;
  img.alt = "";
  const name = document.createElement("span");
  name.className = "qgt-name";
  name.textContent = who;
  b.append(img, name);
  return b;
}

// "Who worked on it": the watched people who worked on the issue, most points first.
// One or two people: their pictures and names ("Sam, Alex"). Three or more: overlapping pictures
// only, at most MAX_AVATARS, then "+n"; hovering shows every name. Clicking the badge opens a panel
// that explains the points (whyPanel).
const MAX_AVATARS = 3;

const shownName = (p, names) => names[p.login.toLowerCase()]?.name || p.name || p.login;

function avatar(login) {
  const img = document.createElement("img");
  img.src = `https://github.com/${encodeURIComponent(login)}.png?size=40`;
  img.alt = "";
  return img;
}

// How each kind of action reads in the panel, and in the rule line under it.
const KINDS = {
  comments: ["comment", "comments", "Comments"],
  move: ["move", "moves", "Moving the card"],
  assign: ["assignment change", "assignment changes", "Assigning"],
  close: ["close or reopen", "closes or reopens", "Closing"],
  open: ["opened it", "opened it", "Opening it"],
  labels: ["label change", "label changes", "Labels"],
  fields: ["other field change", "other field changes", "Other fields"],
};
const pts = (n) => `${n} ${n === 1 ? "point" : "points"}`;

function didText(did = {}) {
  return Object.keys(KINDS).filter((k) => did[k]).map((k) => (k === "open" ? KINDS.open[0] : `${did[k]} ${did[k] === 1 ? KINDS[k][0] : KINDS[k][1]}`)).join(", ");
}

// Keeps a click, a touch or Enter and Space on the badge from opening the card or starting a drag.
function quiet(el) {
  for (const type of ["pointerdown", "mousedown", "touchstart", "dragstart"]) el.addEventListener(type, (e) => e.stopPropagation());
  el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") e.stopPropagation(); });
}

// The badge that opened the panel, so a second click closes it and Escape gives focus back to it.
let panelOpener = null;

function closePanel(refocus = false) {
  const panel = document.getElementById("qgt-why");
  if (!panel) return;
  panel.remove();
  panelOpener?.setAttribute("aria-expanded", "false");
  if (refocus && panelOpener?.isConnected) panelOpener.focus({ preventScroll: true });
  panelOpener = null;
}

function whyPanel(anchor, info, names, mode, byKeyboard) {
  closePanel();
  const panel = document.createElement("div");
  panel.id = "qgt-why";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Who worked on it");
  quiet(panel);
  panel.addEventListener("click", (e) => e.stopPropagation());
  const title = document.createElement("strong");
  title.className = "qgt-why-title";
  title.textContent = "Who worked on it";
  panel.append(title);
  for (const p of info.people) {
    const row = document.createElement("div");
    row.className = "qgt-why-row";
    const img = avatar(p.login);
    img.style.setProperty("--qgt-ring", personColor(p.login, names));
    const text = document.createElement("span");
    const head = document.createElement("span");
    head.className = "qgt-why-name";
    head.textContent = shownName(p, names);
    const score = document.createElement("span");
    score.className = "qgt-why-points";
    score.textContent = pts(p.points);
    const detail = document.createElement("span");
    detail.className = "qgt-why-detail";
    detail.textContent = `${didText(p.did)}. Last: ${p.what}, ${new Date(p.at).toLocaleDateString()}`;
    text.append(head, detail);
    row.append(img, text, score);
    panel.append(row);
  }
  const rule = document.createElement("p");
  rule.className = "qgt-why-rule";
  const weights = mode.weights || {};
  const counted = Object.keys(KINDS).filter((k) => weights[k] > 0).map((k) => `${KINDS[k][2]} ${weights[k]}`);
  rule.textContent = `Points: ${counted.join(", ")}.${mode.recent ? " The last 7 days count double." : ""}${info.partial ? " Long issue: only the newest activity is counted." : ""}`;
  const settings = document.createElement("button");
  settings.type = "button";
  settings.className = "qgt-why-link";
  settings.textContent = "Change points in settings";
  settings.addEventListener("click", () => api.runtime.sendMessage({ type: "openOptions" }).catch(() => {}));
  panel.append(rule, settings);
  document.body.append(panel);
  // Under the badge, kept inside the window.
  const r = anchor.getBoundingClientRect();
  const left = Math.max(8, Math.min(r.left, window.innerWidth - panel.offsetWidth - 8));
  const below = r.bottom + 6 + panel.offsetHeight <= window.innerHeight;
  panel.style.left = `${left}px`;
  panel.style.top = `${below ? r.bottom + 6 : Math.max(8, r.top - 6 - panel.offsetHeight)}px`;
  panelOpener = anchor;
  anchor.setAttribute("aria-expanded", "true");
  // Opened with the keyboard: focus moves into the panel. A mouse click leaves focus where it was.
  if (byKeyboard) settings.focus({ preventScroll: true });
}

// Closing: any press outside the panel and its badge (caught first, so drags and buttons that stop
// their clicks count too), Escape (kept from GitHub, so its own side pane stays open), scrolling the
// page (not the panel itself), or resizing the window.
document.addEventListener("pointerdown", (e) => { if (!e.target.closest?.("#qgt-why") && !panelOpener?.contains(e.target)) closePanel(); }, true);
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || !document.getElementById("qgt-why")) return;
  e.stopPropagation();
  closePanel(true);
}, true);
document.addEventListener("scroll", (e) => { if (!e.target.closest?.("#qgt-why")) closePanel(); }, true);
window.addEventListener("resize", () => closePanel());

function activityBadge(info, names, mode) {
  const people = info.people;
  const all = people.map((p) => shownName(p, names)).join(", ");
  const b = document.createElement("button");
  b.type = "button";
  b.title = `${all}. Click for the points.`;
  b.setAttribute("aria-label", `${all} worked on it. Show points.`);
  b.setAttribute("aria-haspopup", "dialog");
  b.setAttribute("aria-expanded", "false");
  quiet(b);
  b.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (panelOpener === b) return closePanel(e.detail === 0);
    whyPanel(b, info, names, mode, e.detail === 0);
  });
  // Overlapping pictures, each ringed in the person's colour.
  const stack = document.createElement("span");
  stack.className = "qgt-stack";
  for (const p of people.slice(0, MAX_AVATARS)) {
    const img = avatar(p.login);
    img.style.setProperty("--qgt-ring", personColor(p.login, names));
    stack.append(img);
  }
  // One or two people: a badge in the first person's colour with their names.
  if (people.length <= 2) {
    b.className = "qgt-badge qgt-primary qgt-activity qgt-why-open";
    b.style.setProperty("--qgt-person", personColor(people[0].login, names));
    b.style.setProperty("--qgt-person-text", textOn(personColor(people[0].login, names)));
    const name = document.createElement("span");
    name.className = "qgt-name";
    name.textContent = all;
    b.append(stack, name);
    return b;
  }
  // Three or more: the pictures only, then "+n". Hovering shows every name.
  b.className = "qgt-group qgt-why-open";
  b.append(stack);
  if (people.length > MAX_AVATARS) {
    const n = document.createElement("span");
    n.className = "qgt-group-n";
    n.textContent = `+${people.length - MAX_AVATARS}`;
    b.append(n);
  }
  return b;
}

// Hides GitHub's own chip for a field value a tag already shows (for example "Customer · Globex"),
// only on screen and only while the extension runs, so the board stays the backup.
// The chip is the outermost element whose whole text is exactly that value.
function hideFieldChip(card, value) {
  for (const el of card.querySelectorAll("span, div")) {
    if (el.closest(".qgt-line, .qgt-badge, .qgt-group, .qgt-tag") || el.children.length > 2 || el.textContent.trim() !== value) continue;
    let chip = el;
    while (chip.parentElement && chip.parentElement !== card && chip.parentElement.textContent.trim() === value) chip = chip.parentElement;
    chip.classList.add("qgt-hidden");
  }
}

// --- Others' cards: faded or hidden -------------------------------------------------------------

// A card someone else is on: its badge shows another person and not you. "Who set the status": the
// person who set one of your statuses. "Who worked on it": the watched people who worked on it, when
// you are not one of them. Cards without a badge, or not yet answered, always stay.
function takenByOthers(info, statuses, track, me) {
  const mine = String(me || "").toLowerCase();
  if (!mine || !info) return false;
  if (track === "activity") {
    const people = Array.isArray(info.people) ? info.people.filter((p) => p?.login) : [];
    return people.length > 0 && !people.some((p) => p.login.toLowerCase() === mine);
  }
  if (!info.login || !statuses.some((s) => s.toLowerCase() === String(info.status).toLowerCase())) return false;
  return info.login.toLowerCase() !== mine;
}

// The board button: "Show all" for a quick look, "Hide again" to go back. Only for this page; the
// setting itself stays as saved.
let peeking = false;

function othersButton(mode) {
  let b = document.getElementById("qgt-others");
  if (mode !== "fade" && mode !== "hide") {
    peeking = false;
    document.documentElement.classList?.remove("qgt-peek");
    return b?.remove();
  }
  if (!b) {
    b = document.createElement("button");
    b.id = "qgt-others";
    b.type = "button";
    b.addEventListener("click", () => {
      peeking = !peeking;
      document.documentElement.classList.toggle("qgt-peek", peeking);
      othersButton(b.dataset.mode);
    });
    document.body.appendChild(b);
  }
  b.dataset.mode = mode;
  const what = mode === "hide" ? "hidden" : "faded";
  b.textContent = peeking ? "Showing all cards · Hide others" : `Others' cards ${what} · Show all`;
  b.setAttribute("aria-pressed", String(peeking));
}

// --- Copy-link button beside "repo #123" -------------------------------------------------------

// A short message at the bottom of the page after a copy. One toast at a time; a new copy restarts it.
let toastTimer = null;
function toast(text, ok = true) {
  let t = document.getElementById("qgt-toast");
  if (!t) {
    t = document.createElement("div");
    t.id = "qgt-toast";
    t.setAttribute("role", "status");
    t.setAttribute("aria-live", "polite");
    document.body.appendChild(t);
  }
  t.textContent = text;
  t.classList.toggle("qgt-toast-err", !ok);
  t.classList.add("qgt-toast-show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("qgt-toast-show"), 1800);
}

const SVG_NS = "http://www.w3.org/2000/svg";

function svgIcon(paths) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

const COPY_PATHS = ["M5.5 5.5V3.25c0-.97.78-1.75 1.75-1.75h5.5c.97 0 1.75.78 1.75 1.75v5.5c0 .97-.78 1.75-1.75 1.75H10.5", "M3.25 5.5h5.5c.97 0 1.75.78 1.75 1.75v5.5c0 .97-.78 1.75-1.75 1.75h-5.5c-.97 0-1.75-.78-1.75-1.75v-5.5c0-.97.78-1.75 1.75-1.75Z"];
const DONE_PATHS = ["M3.5 8.5l3 3 6-7"];

// The button must not open the card or start a drag, so it stops those events before GitHub sees them.
function copyButton(url, ref) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "qgt-copy";
  btn.dataset.url = url;
  btn.title = "Copy issue link";
  btn.setAttribute("aria-label", "Copy issue link");
  btn.append(svgIcon(COPY_PATHS));
  quiet(btn);
  btn.addEventListener("click", async (e) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(btn.dataset.url);
      btn.classList.add("qgt-copied");
      btn.replaceChildren(svgIcon(DONE_PATHS));
      btn.title = "Copied";
      toast(ref ? `Copied link to ${ref}` : "Link copied");
    } catch {
      btn.title = "Could not copy";
      toast("Could not copy the link", false);
    }
    setTimeout(() => {
      btn.classList.remove("qgt-copied");
      btn.replaceChildren(svgIcon(COPY_PATHS));
      btn.title = "Copy issue link";
    }, 1200);
  });
  return btn;
}

function ensureCopyButton(anchor, url) {
  const next = anchor.nextElementSibling;
  if (next?.classList.contains("qgt-copy")) {
    next.dataset.url = url;
    return;
  }
  anchor.insertAdjacentElement("afterend", copyButton(url, anchor.textContent.trim()));
}

// One line per card under its top row: the owner badge, then a tag per matching card colour rule.
// The card itself gets one coloured border: the first matching rule's colour.
// mode: { track, weights, recent } from the background; weights and recent only for "Who worked on it".
function render(card, anchor, link, info, statuses, names, features = {}, mode = {}, key = "") {
  const track = mode.track || "field";
  if (features.copy === false) card.querySelectorAll(".qgt-copy").forEach((b) => b.remove());
  else if (link && anchor !== link) ensureCopyButton(anchor, link.href.split(/[?#]/)[0]);
  const activity = track === "activity";
  const people = activity && features.badges !== false && Array.isArray(info?.people) ? info.people.filter((p) => p?.login) : [];
  const idx = !activity && info?.login && features.badges !== false ? statuses.findIndex((s) => s.toLowerCase() === String(info.status).toLowerCase()) : -1;
  const cls = idx === 0 ? "qgt-primary" : idx > 0 ? "qgt-secondary" : "";
  const who = cls ? names[info.login.toLowerCase()]?.name || info.name || info.login : "";
  const color = cls ? personColor(info.login, names) : "";
  const tags = (Array.isArray(info?.tags) ? info.tags : []).filter((t) => /^#[0-9a-fA-F]{6}$/.test(t?.color) && t.text);
  const border = tags[0]?.color || "";
  // GitHub re-renders cards, which can drop our classes or nodes, so both are re-checked every scan.
  card.classList.toggle("qgt-hl-rule", Boolean(border));
  if (border) card.style.setProperty("--qgt-rule", border);
  else card.style.removeProperty("--qgt-rule");
  const taken = features.badges !== false && (mode.others === "fade" || mode.others === "hide") && takenByOthers(info, statuses, track, mode.me);
  card.classList.toggle("qgt-other-fade", taken && mode.others === "fade");
  card.classList.toggle("qgt-other-hide", taken && mode.others === "hide");
  const hideChips = () => tags.forEach((t) => t.value && hideFieldChip(card, t.value));
  const showsSomething = Boolean(cls || people.length || tags.length);
  const sig = JSON.stringify([cls, who, color, tags, people, info?.partial, people.length ? [names, mode] : 0]);
  if (card.dataset.qgtSig === sig && (!showsSomething || card.querySelector(".qgt-line, .qgt-badge, .qgt-group, .qgt-tag"))) return hideChips();
  card.dataset.qgtSig = sig;
  card.querySelectorAll(".qgt-line, .qgt-badge, .qgt-group, .qgt-tag").forEach((n) => n.remove());
  card.querySelectorAll(".qgt-hidden").forEach((n) => n.classList.remove("qgt-hidden"));
  hideChips();

  const parts = [];
  if (cls) parts.push(ownerBadge(info, cls, who, color));
  if (people.length) parts.push(activityBadge({ ...info, people, key }, names, mode));
  for (const t of tags) parts.push(tag(t.text, t.color));
  if (!parts.length) return;

  const row = topRow(card, anchor, link);
  if (row) {
    const line = document.createElement("div");
    line.className = "qgt-line";
    line.append(...parts);
    row.insertAdjacentElement("afterend", line);
  } else {
    anchor.after(...parts);
  }
}

// One scan at a time: a scan asked for while one runs happens right after it, once.
async function scan() {
  if (scanning) {
    rescan = true;
    return;
  }
  scanning = true;
  try {
    await scanOnce();
  } finally {
    scanning = false;
    if (rescan) {
      rescan = false;
      schedule();
    }
  }
}

// The board view this page shows ("/orgs/acme/projects/7/views/3"), so "Who worked on it" can follow its columns.
function currentView() {
  const m = location.pathname.match(/^\/(?:orgs|users)\/([^/]+)\/projects\/(\d+)\/views\/(\d+)/);
  return m ? { owner: m[1], number: Number(m[2]), view: Number(m[3]) } : null;
}

// A card that moved to another column, or whose text changed while it stayed on screen, was moved or
// edited: it is asked again at once instead of waiting for the two-minute cache. GitHub also redraws
// cards on its own (scrolling, loading), so a redrawn card only counts when its column changed, and
// a card counts only once it had settled for a moment.
const seen = new Map(); // key -> { el, column, text, since }
const movedAt = new Map(); // key -> { at, before }: when the card was seen moving, and the latest change known then
const knownChange = new Map(); // key -> changedAt of the latest answer drawn for it
let seenPage = "";
const SETTLE_MS = 3000;
let recheck = new Set();

// The board column a card sits in, "" outside a board view (the table view has no columns).
const columnOf = (card) => card.closest?.("[data-board-column]")?.getAttribute("data-board-column") || "";

// The card's own text, without anything the extension drew into it.
function ownText(node) {
  let text = "";
  for (const c of node.childNodes || []) {
    if (c.nodeType === 3) text += c.nodeValue;
    else if (c.nodeType === 1 && !OURS.some((cls) => c.classList?.contains(cls))) text += ownText(c);
  }
  return text;
}

function changedCards(found, now = Date.now()) {
  // The path only: opening a card's side panel or changing the filter changes the query, not the board.
  const page = location.pathname;
  // A new page, or a board tab left open for a long time, starts over.
  if (page !== seenPage || seen.size > 5000 || knownChange.size > 5000) {
    seenPage = page;
    seen.clear();
    movedAt.clear();
    knownChange.clear();
  }
  const changed = new Set();
  for (const f of found) {
    const column = columnOf(f.card);
    const text = ownText(f.card).replace(/\s+/g, " ").trim();
    const last = seen.get(f.key);
    // On a view whose columns are known to be another field, a move changes nothing we show.
    const moved = Boolean(last && last.column && column && last.column !== column) && !(columnsField && !columnsAreField());
    const edited = Boolean(last && last.el === f.card && last.text !== text);
    if (moved) movedAt.set(f.key, { at: now, before: knownChange.get(f.key) });
    if ((moved || edited) && now - last.since >= SETTLE_MS) changed.add(f.key);
    if (!last || moved || edited || last.el !== f.card) seen.set(f.key, { el: f.card, column, text, since: moved || edited || !last ? now : last.since });
  }
  return changed;
}

// An answer given before GitHub logged a move. This is the one place that plans asking a card again.
// Three signs:
// - the answer is pending: GitHub has the new value but no logged change for it yet;
// - the card sits in one of your status columns but the answer names another status (a bulk move, or a
//   card new to the board because its field was empty, is never seen moving);
// - the card was seen moving, and the latest change in the answer is older than that move.
// GitHub can take a while, most with a bulk move, so such a card is asked again after 5, 15, 45 and
// 90 seconds until the answer is right. The tries are counted per card and column, then it stops.
// The last two signs only hold when the view's columns are your field. The first time one shows, the
// board asks once per page which field they are (one call, cached per view). While that is not known
// (or the answer never comes), a card seen moving gets one try; when the columns are another field
// (Status while you follow QA Status), only pending answers are asked again.
const STALE_RETRY_MS = [5000, 15000, 45000, 90000];
const CLOCK_SLACK_MS = 60 * 1000; // GitHub's clock and this computer's can differ a little
const stale = new Map(); // "key|column" -> { tries, waiting, due }
const dueSince = new Map(); // key -> when its waiting ask was planned
const answeredAt = new Map(); // key -> time of the latest answer drawn for it (the background's ts)
let stalePage = "";
let columnsAsked = false; // the next lookup asks which field the columns are (once per page)
let columnsSent = false;
let columnsField = null; // { columns, field } once known for this page

// Whether the view's columns are known to be the followed field (set by staleCards).
const columnsAreField = () => Boolean(columnsField) && String(columnsField.columns).toLowerCase() === String(columnsField.field).toLowerCase();

function staleCards(found, resp) {
  const page = location.pathname;
  if (page !== stalePage || stale.size > 5000 || answeredAt.size > 5000) {
    stalePage = page;
    stale.clear();
    dueSince.clear();
    answeredAt.clear();
    columnsAsked = false;
    columnsSent = false;
    columnsField = null;
  }
  // Who worked on it has no status to check, and with badges off no status is drawn.
  if (resp?.track === "activity" || resp?.features?.badges === false) return [];
  if (resp?.columns) columnsField = { columns: resp.columns, field: resp.field };
  const sameField = columnsAreField();
  // No status at all on the board's own Status means nothing was ever logged (asking again changes
  // nothing); on an issue field it means the value was not set yet when the answer was given.
  const blankCounts = String(resp?.field || "").toLowerCase() !== "status";
  const statuses = (resp?.statuses || []).map((x) => String(x).toLowerCase());
  const out = [];
  for (const f of found) {
    const a = resp?.result?.[f.key];
    const column = columnOf(f.card).toLowerCase();
    if (!a || !column) continue;
    // Older than the move: no newer change than the one known when it moved; for a card with no
    // answer before the move, a change from before the move (with some slack for the two clocks).
    const moved = movedAt.get(f.key);
    const old = moved !== undefined && (moved.before ? !(String(a.changedAt || "") > moved.before) : !(Date.parse(a.changedAt) >= moved.at - CLOCK_SLACK_MS));
    const wrong = statuses.includes(column) && (Boolean(a.status) || blankCounts) && String(a.status ?? "").toLowerCase() !== column;
    if ((old || wrong) && !columnsAsked) {
      columnsAsked = true;
      schedule();
    }
    const id = `${f.key}|${column}`;
    const unsure = !a.pending && !sameField && !columnsField && old;
    if (!a.pending && !(sameField && (old || wrong)) && !unsure) {
      stale.delete(id);
      // Until the column answer is in, the move is kept, so the "older than the move" sign can still
      // be read once it says the columns are your field.
      if (columnsField || !(old || wrong)) movedAt.delete(f.key);
      continue;
    }
    const s = stale.get(id) || { tries: 0, waiting: false };
    if (s.waiting || s.tries >= (unsure ? 1 : STALE_RETRY_MS.length)) continue;
    // A card has one plan: the one for the column it sits in now.
    for (const other of stale.keys()) if (other !== id && other.slice(0, other.lastIndexOf("|")) === f.key) stale.delete(other);
    const plan = { tries: s.tries + 1, waiting: true, due: false };
    stale.set(id, plan);
    out.push({ key: f.key, id, plan, wait: STALE_RETRY_MS[s.tries] });
  }
  return out;
}

// Asks the cards again after their wait. A stale card's next try is planned only once the answer to
// this one is in (answered, below), even when it had to wait for a later scan.
function askAgain(list) {
  for (const { key, id, plan, wait } of list) {
    const since = Date.now();
    setTimeout(() => {
      // Settled in the meantime, moved to another column, replaced, or the page changed: nothing to ask.
      if (stale.get(id) !== plan) return;
      plan.due = true;
      dueSince.set(key, since);
      recheck.add(key);
      schedule();
    }, wait);
  }
}

// These cards were asked again, or need not be: a stale card whose wait is over may plan its next
// try. One whose wait is not over yet keeps its timer, so it never gets two.
function answered(keys) {
  const done = new Set(keys);
  for (const [id, s] of stale) {
    if (!s.due || !done.has(id.slice(0, id.lastIndexOf("|")))) continue;
    s.waiting = false;
    dueSince.delete(id.slice(0, id.lastIndexOf("|")));
  }
}

async function scanOnce() {
  // A hidden tab asks GitHub for nothing, even when GitHub redraws the board in the background.
  if (document.hidden) return;
  const found = [];
  document.querySelectorAll("[data-board-card-id], [role='row']").forEach((card) => {
    const c = cardInfo(card);
    if (c) found.push({ card, ...c });
  });
  if (!found.length) return;
  const keys = [...new Set(found.map((f) => f.key))];
  const changed = changedCards(found);
  // At most 10 cards are asked again per scan (the background takes no more); after a good answer the
  // rest go in the next scan right away, so a big bulk move is worked through in steps.
  // A card asked again that got a newer answer since its ask was planned (a carried-over card the last
  // answer brought fresh, or the minute scan) needs no second ask. A card off screen (a long column, a
  // filter) is not asked. Both are freed, so their next try can be planned from the answer they get.
  const done = [...recheck].filter((k) => !keys.includes(k) || answeredAt.get(k) >= dueSince.get(k));
  done.forEach((k) => recheck.delete(k));
  answered(done);
  const want = [...new Set([...changed, ...recheck])].filter((k) => keys.includes(k));
  const fresh = want.slice(0, 10);
  let sending = false;
  recheck = new Set(want.slice(10));
  const draw = (resp, cards = found) => {
    const mode = { track: resp?.track, weights: resp?.weights, recent: resp?.recent, others: resp?.others, me: resp?.me };
    for (const f of cards) render(f.card, f.anchor, f.link, resp?.result?.[f.key], resp?.statuses || [], resp?.names || {}, resp?.features || {}, mode, f.key);
    othersButton(resp?.features?.badges === false ? "show" : resp?.others);
  };
  try {
    // The first time, draw what the extension already knows straight away, then the fresh answer.
    if (!drawn) {
      drawn = true;
      const cached = await api.runtime.sendMessage({ type: "lookupCached", keys, view: currentView() });
      if (Object.keys(cached?.result || {}).length) draw(cached);
    }
    sending = true;
    const resp = await api.runtime.sendMessage({ type: "lookup", keys, view: currentView(), ...(fresh.length ? { fresh } : {}), ...(columnsAsked && !columnsSent ? { columns: true } : {}) });
    sending = false;
    failures = 0;
    if (resp?.error === "no-token") return notice("no GitHub token yet. Click here to add one.");
    notice(resp?.error || null);
    if (resp?.error) {
      // Cards that did get an answer are drawn. The rest keep what is on screen, except cards not drawn
      // yet, which still get their copy button; cards that were to be asked again wait for the next scan.
      const got = resp.result || {};
      fresh.filter((k) => !got[k]).forEach((k) => recheck.add(k));
      answered(fresh.filter((k) => got[k]));
      return draw(resp, found.filter((f) => got[f.key] || !f.card.dataset.qgtSig));
    }
    // Only a good answer counts as having asked which field the columns are; after an error the
    // question goes with the next lookup again.
    if (columnsAsked) columnsSent = true;
    for (const [k, a] of Object.entries(resp.result || {})) {
      if (a?.ts) answeredAt.set(k, a.ts);
      if (a?.changedAt) knownChange.set(k, a.changedAt);
    }
    answered(fresh);
    draw(resp);
    askAgain(staleCards(found, resp));
    if (recheck.size) schedule();
  } catch (e) {
    // Only a reloaded or updated extension cuts the page off for good. Anything else (the background
    // waking up, a dropped message) is tried again a few seconds later, up to three times.
    if (!api.runtime?.id || /context invalidated/i.test(String(e?.message))) return notice("the extension was updated. Reload this page.");
    // Only asks that never reached the background are kept; an error while drawing is not GitHub's.
    if (sending) fresh.forEach((k) => recheck.add(k));
    if (++failures <= 3) setTimeout(schedule, 2000 * failures);
    else notice("lost contact with the extension. Reload this page.");
  }
}

// Waits for GitHub to stop redrawing the board, but never more than a second, and only briefly the
// first time so cards are drawn soon after the page loads.
function schedule() {
  clearTimeout(timer);
  const now = Date.now();
  waitingSince ||= now;
  const wait = now - waitingSince >= 1000 ? 0 : drawn ? 400 : 100;
  timer = setTimeout(() => {
    waitingSince = 0;
    scan();
  }, wait);
}

const OURS = ["qgt-badge", "qgt-group", "qgt-tag", "qgt-line", "qgt-copy"];
const ours = (n) => n.nodeType !== 1 || ["qgt-notice", "qgt-toast", "qgt-why", "qgt-others"].includes(n.id) || OURS.some((c) => n.classList?.contains(c)) || n.parentElement?.classList?.contains("qgt-copy");
new MutationObserver((muts) => {
  if (muts.every((m) => [...m.addedNodes].every(ours) && [...m.removedNodes].every(ours))) return;
  schedule();
}).observe(document.body, { childList: true, subtree: true });
// Every minute, picks up moves made by others and refreshes the times. A hidden tab asks GitHub for
// nothing; it catches up as soon as it is shown again.
setInterval(() => { if (!document.hidden) scan(); }, 60 * 1000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) schedule(); });
// Fade, hide or show others' cards as soon as the setting changes, from cards already known.
api.storage?.onChanged?.addListener((changes, area) => { if (area === "local" && changes.others) schedule(); });
schedule();
