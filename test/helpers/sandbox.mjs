// Loads the extension's real scripts into an isolated VM context with a fake browser API and a fake
// GitHub, so tests exercise the shipped code without a browser, a network or a token.
import fs from "node:fs";
import vm from "node:vm";

const read = (path) => fs.readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

function listenerSlot() {
  const fns = [];
  return { addListener: (fn) => fns.push(fn), fns };
}

export function fakeBrowser({ storage = {}, session = {}, extensionId = "test-extension", manifest = {} } = {}) {
  const store = { ...storage };
  const badge = {};
  return {
    badge,
    store,
    api: {
      runtime: {
        id: extensionId,
        onMessage: listenerSlot(),
        onInstalled: listenerSlot(),
        onStartup: listenerSlot(),
        getManifest: () => ({ version: "0.0.0-test", ...manifest }),
        openOptionsPage: async () => {},
        sendMessage: async () => ({}),
      },
      storage: {
        local: {
          get: async (keys) => {
            const list = Array.isArray(keys) ? keys : [keys];
            return Object.fromEntries(list.filter((k) => k in store).map((k) => [k, store[k]]));
          },
          set: async (obj) => Object.assign(store, obj),
        },
        // Session storage is a plain object the test can share between two workers, like a restart.
        session: {
          get: async (key) => (key in session ? { [key]: structuredClone(session[key]) } : {}),
          set: async (obj) => Object.assign(session, structuredClone(obj)),
          remove: async (key) => { delete session[key]; },
        },
        onChanged: listenerSlot(),
      },
      alarms: {
        created: 0,
        create(name) { this.created++; this.names = [...(this.names || []), name]; },
        get: async function (name) { return this.names?.includes(name) ? { name } : undefined; },
        clear: async function (name) { this.names = (this.names || []).filter((n) => n !== name); return true; },
        onAlarm: listenerSlot(),
      },
      action: {
        onClicked: listenerSlot(),
        setPopup: async ({ popup }) => { badge.popup = popup; },
        setBadgeText: async ({ text }) => { badge.text = text; },
        setBadgeBackgroundColor: async () => {},
        setTitle: async ({ title }) => { badge.title = title; },
      },
      permissions: { contains: async () => true, request: async () => true },
    },
  };
}

// A fake GitHub GraphQL endpoint. `respond(query, variables)` returns the `data` object.
export function fakeGitHub(respond) {
  const calls = [];
  const fetch = async (url, init) => {
    const { query, variables } = JSON.parse(init.body);
    calls.push({ url, query, variables, headers: init.headers });
    const data = await respond(query, variables || {});
    return { ok: true, status: 200, json: async () => ({ data }) };
  };
  return { fetch, calls };
}

export function loadServiceWorker({ storage, session, fetch, extensionId } = {}) {
  const browser = fakeBrowser({ storage, session, extensionId });
  const context = vm.createContext({ chrome: browser.api, fetch, console, setTimeout, clearTimeout, Promise, URL, structuredClone });
  vm.runInContext(read("src/shared/defaults.js"), context, { filename: "defaults.js" });
  vm.runInContext(read("src/background/service-worker.js"), context, { filename: "service-worker.js" });
  const send = (msg, sender = { id: browser.api.runtime.id }) =>
    new Promise((resolve) => {
      const handled = browser.api.runtime.onMessage.fns[0](msg, sender, resolve);
      if (handled !== true) resolve({ ignored: true });
    });
  return { context, browser, send };
}

// The content script only needs a few DOM globals to load; scanning finds no cards.
export function loadBoardScript() {
  const browser = fakeBrowser();
  const fakeDocument = {
    querySelectorAll: () => [],
    getElementById: () => null,
    body: {},
    hidden: false,
    addEventListener: () => {},
    documentElement: { style: { setProperty: () => {} } },
  };
  const context = vm.createContext({
    chrome: browser.api,
    document: fakeDocument,
    window: { addEventListener: () => {}, innerWidth: 1280, innerHeight: 800 },
    location: { pathname: "/orgs/acme-labs/projects/7/views/3" },
    MutationObserver: class { observe() {} },
    setInterval: () => 0,
    setTimeout: () => 0,
    clearTimeout: () => {},
    console,
  });
  vm.runInContext(read("src/content/board-badges.js"), context, { filename: "board-badges.js" });
  return { context };
}

// Helpers to build GitHub-shaped issue data.
export const event = (field, value, login, at, kind = "changed") =>
  kind === "added"
    ? { createdAt: at, value, actor: { login }, issueField: { name: field } }
    : { createdAt: at, newValue: value, actor: { login }, issueField: { name: field } };

export const issue = ({ events = [], fields = {}, labels = [] } = {}) => ({
  labels: { nodes: labels.map((name) => ({ name })) },
  issueFieldValues: {
    nodes: Object.entries(fields).map(([name, v]) =>
      v.text ? { value: v.text, field: { name } } : { name: v, field: { name } }),
  },
  timelineItems: { nodes: events },
});
