// Finds project board cards, asks the background script who set each card's
// status field, and renders a badge beside the "repo #123" label.
const api = typeof browser !== "undefined" && browser.runtime ? browser : chrome;
const ISSUE_RE = /github\.com\/([^/]+)\/([^/]+)\/issues\/(\d+)(?:$|[?#])/;
let timer = null;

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
  n.textContent = `QA GitHub Toolkit: ${text}`;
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

// The top row of a board card ("repo #123" + avatar) is the highest ancestor of the label that does
// not also contain the title link. Our line goes right after it, however deeply GitHub nests the card.
function topRow(card, anchor, link) {
  if (!card.matches("[data-board-card-id]") || !link || anchor === link || anchor.contains(link)) return null;
  let row = anchor;
  while (row.parentElement && row.parentElement !== card && !row.parentElement.contains(link)) row = row.parentElement;
  return row === anchor ? null : row;
}

function tag(cls, text, title) {
  const t = document.createElement("span");
  t.className = `qgt-tag ${cls}`;
  t.textContent = text;
  if (title) t.title = title;
  return t;
}

function ownerBadge(info, cls, who, color) {
  const b = document.createElement("span");
  b.className = `qgt-badge ${cls}`;
  b.style.setProperty("--qgt-person", color);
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

// Hides GitHub's own chip for a field value we already show (the Customer and critical Priority fields),
// only on screen and only while the extension runs, so the board stays the backup.
// The chip is the outermost element whose whole text is exactly that value.
function hideFieldChip(card, value) {
  for (const el of card.querySelectorAll("span, div")) {
    if (el.closest(".qgt-line, .qgt-badge, .qgt-tag") || el.children.length > 2 || el.textContent.trim() !== value) continue;
    let chip = el;
    while (chip.parentElement && chip.parentElement !== card && chip.parentElement.textContent.trim() === value) chip = chip.parentElement;
    chip.classList.add("qgt-hidden");
  }
}

// --- Copy-link button beside "repo #123" -------------------------------------------------------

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
function copyButton(url) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "qgt-copy";
  btn.dataset.url = url;
  btn.title = "Copy issue link";
  btn.setAttribute("aria-label", "Copy issue link");
  btn.append(svgIcon(COPY_PATHS));
  for (const type of ["pointerdown", "mousedown", "dragstart"]) btn.addEventListener(type, (e) => e.stopPropagation());
  btn.addEventListener("click", async (e) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(btn.dataset.url);
      btn.classList.add("qgt-copied");
      btn.replaceChildren(svgIcon(DONE_PATHS));
      btn.title = "Copied";
    } catch {
      btn.title = "Could not copy";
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
  anchor.insertAdjacentElement("afterend", copyButton(url));
}

// One line per card under its top row: the owner badge, then the customer and critical tags.
// The card itself gets a coloured border: red for critical, orange for customer.
function render(card, anchor, link, info, statuses, names) {
  if (link && anchor !== link) ensureCopyButton(anchor, link.href.split(/[?#]/)[0]);
  const idx = info ? statuses.findIndex((s) => s.toLowerCase() === String(info.status).toLowerCase()) : -1;
  const cls = idx === 0 ? "qgt-primary" : idx > 0 ? "qgt-secondary" : "";
  const who = cls ? names[info.login.toLowerCase()]?.name || info.login : "";
  const color = cls ? personColor(info.login, names) : "";
  const customer = info?.customer || null;
  const critical = info?.critical || null;
  // GitHub re-renders cards, which can drop our classes or nodes, so both are re-checked every scan.
  card.classList.toggle("qgt-hl-critical", Boolean(critical));
  card.classList.toggle("qgt-hl-customer", Boolean(customer) && !critical);
  const showsSomething = Boolean(cls || customer || critical);
  const sig = JSON.stringify([cls, who, color, customer, critical]);
  if (card.dataset.qgtSig === sig && (!showsSomething || card.querySelector(".qgt-line, .qgt-badge, .qgt-tag"))) {
    if (typeof customer === "string") hideFieldChip(card, customer);
    if (critical) hideFieldChip(card, critical);
    return;
  }
  card.dataset.qgtSig = sig;
  card.querySelectorAll(".qgt-line, .qgt-badge, .qgt-tag").forEach((n) => n.remove());
  card.querySelectorAll(".qgt-hidden").forEach((n) => n.classList.remove("qgt-hidden"));
  if (typeof customer === "string") hideFieldChip(card, customer);
  if (critical) hideFieldChip(card, critical);

  const parts = [];
  if (cls) parts.push(ownerBadge(info, cls, who, color));
  if (critical) parts.push(tag("qgt-tag-critical", critical.split(":")[0].trim(), critical));
  if (customer) parts.push(tag("qgt-tag-customer", customer === true ? "Customer" : `Customer · ${customer}`, customer === true ? "Customer issue" : `Customer: ${customer}`));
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

async function scan() {
  const found = [];
  document.querySelectorAll("[data-board-card-id], [role='row']").forEach((card) => {
    const c = cardInfo(card);
    if (c) found.push({ card, ...c });
  });
  if (!found.length) return;
  let resp;
  try {
    resp = await api.runtime.sendMessage({ type: "lookup", keys: [...new Set(found.map((f) => f.key))] });
  } catch {
    return notice("the extension was updated. Reload this page.");
  }
  if (resp?.error === "no-token") return notice("no GitHub token yet. Click here to add one.");
  notice(resp?.error || null);
  if (resp?.colors) {
    document.documentElement.style.setProperty("--qgt-customer", resp.colors.customer);
    document.documentElement.style.setProperty("--qgt-critical", resp.colors.critical);
  }
  for (const f of found) render(f.card, f.anchor, f.link, resp?.result?.[f.key], resp?.statuses || [], resp?.names || {});
}

function schedule() {
  clearTimeout(timer);
  timer = setTimeout(scan, 400);
}

const OURS = ["qgt-badge", "qgt-tag", "qgt-line", "qgt-copy"];
const ours = (n) => n.nodeType !== 1 || n.id === "qgt-notice" || OURS.some((c) => n.classList?.contains(c)) || n.parentElement?.classList?.contains("qgt-copy");
new MutationObserver((muts) => {
  if (muts.every((m) => [...m.addedNodes].every(ours) && [...m.removedNodes].every(ours))) return;
  schedule();
}).observe(document.body, { childList: true, subtree: true });
setInterval(scan, 60 * 1000); // picks up moves made by others and refreshes the "3h" times
schedule();
