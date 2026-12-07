// Toolbar popup: lists the cards the signed-in user holds on the configured project.
// Everything from GitHub is written with textContent, never as HTML.
const api = typeof browser !== "undefined" && browser.runtime ? browser : chrome;
/* global QGT_DEFAULTS */
const STALE_DAYS = QGT_DEFAULTS.staleDays;

const $ = (id) => document.getElementById(id);
const list = $("list");
const stats = $("stats");
const refreshBtn = $("refresh");

function held(iso) {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso)) / 60000));
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}


// Icons live as <template> elements in popup.html, so no markup is ever built from strings.
function state(icon, title, text, action) {
  const box = el("div", "state");
  box.append($(`icon-${icon}`).content.cloneNode(true), el("h2", "", title), el("p", "", text));
  if (action) {
    const b = el("button", "", action.label);
    b.type = "button";
    b.addEventListener("click", action.run);
    box.append(b);
  }
  list.replaceChildren(box);
}

function openSettings() {
  api.runtime.openOptionsPage();
  window.close();
}

let painted = "";

function render(data) {
  // Skip identical repaints, and animate only the first paint so a refresh does not flicker.
  const sig = JSON.stringify({ ...data, updated: 0 });
  if (sig === painted) {
    if (data.updated) $("updated").textContent = `Updated ${new Date(data.updated).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
    return;
  }
  if (painted) document.body.classList.add("painted");
  painted = sig;
  stats.replaceChildren();
  if (data.error === "no-token") {
    $("who").textContent = "Not connected";
    return state("key", "Connect GitHub", "Add a GitHub token in the settings to see the cards you hold.", { label: "Open settings", run: openSettings });
  }
  if (data.error === "no-board") {
    $("who").textContent = "No board yet";
    return state("empty", "Pick your board", "Add your organization and board number in the settings.", { label: "Open settings", run: openSettings });
  }
  if (data.error) {
    $("who").textContent = "Something went wrong";
    return state("error", "Could not load your basket", data.error, { label: "Try again", run: () => load(true) });
  }

  $("who").textContent = `@${data.login} · ${data.project}`;
  if (data.colors) {
    document.documentElement.style.setProperty("--customer", data.colors.customer);
    document.documentElement.style.setProperty("--critical", data.colors.critical);
  }
  const avatar = $("avatar");
  avatar.src = `https://github.com/${encodeURIComponent(data.login)}.png?size=72`;
  avatar.hidden = false;
  if (data.projectUrl) {
    $("board").href = data.projectUrl;
    $("board").hidden = false;
  }
  $("footer").hidden = false;
  $("updated").textContent = `Updated ${new Date(data.updated).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;

  data.groups.forEach((g, gi) => {
    const tile = el("div", `stat s${Math.min(gi, 1)}`);
    tile.style.animationDelay = `${gi * 60}ms`;
    tile.append(el("b", "", String(g.items.length)), el("span", "", g.status));
    stats.append(tile);
  });

  const total = data.groups.reduce((n, g) => n + g.items.length, 0);
  if (!total) return state("empty", "Your basket is empty", "Nothing on the board is held by you right now.");

  const frag = document.createDocumentFragment();
  const tpl = $("row-tpl");
  let i = 0;
  data.groups.forEach((g, gi) => {
    if (!g.items.length) return;
    frag.append(el("div", "group-head", g.status));
    for (const it of g.items) {
      const row = tpl.content.firstElementChild.cloneNode(true);
      const days = (Date.now() - new Date(it.at)) / 86400000;
      row.classList.add(`s${Math.min(gi, 1)}`);
      if (days >= STALE_DAYS) row.classList.add("stale");
      row.style.setProperty("--i", i++);
      row.href = it.url;
      row.title = `Held since ${new Date(it.at).toLocaleString()}`;
      const ref = row.querySelector(".row-ref");
      ref.textContent = `${it.repo.split("/")[1]} #${it.number}`;
      const open = it.state !== "CLOSED";
      ref.append(el("span", `issue-state ${open ? "open" : "closed"}`, open ? "open" : "closed"));
      if (it.critical) {
        row.classList.add("critical");
        ref.append(el("span", "issue-flag critical", it.critical.split(":")[0].trim()));
      }
      if (it.customer) {
        row.classList.add("customer");
        ref.append(el("span", "issue-flag customer", it.customer === true ? "customer" : it.customer));
      }
      for (const t of it.tags || []) {
        const flag = el("span", "issue-flag rule", t.text);
        flag.style.setProperty("--flag", t.color);
        ref.append(flag);
      }
      if (!it.critical && !it.customer && it.tags?.length) {
        row.classList.add("rule");
        row.style.setProperty("--rule", it.tags[0].color);
      }
      row.querySelector(".row-title").textContent = it.title;
      row.querySelector(".held").textContent = held(it.at);
      frag.append(row);
    }
  });
  list.replaceChildren(frag);
}

async function load(force = false) {
  refreshBtn.classList.add("spinning");
  refreshBtn.disabled = true;
  try {
    render(await api.runtime.sendMessage({ type: "basket", force }));
  } catch (e) {
    render({ error: String(e.message || e) });
  } finally {
    refreshBtn.classList.remove("spinning");
    refreshBtn.disabled = false;
  }
}

refreshBtn.addEventListener("click", () => load(true));
$("settings").addEventListener("click", openSettings);

// Paint the last snapshot at once, then refresh in place.
api.runtime.sendMessage({ type: "basketSnapshot" })
  .then((snap) => { if (snap && !snap.error) render(snap); })
  .catch(() => {})
  .finally(() => load());
