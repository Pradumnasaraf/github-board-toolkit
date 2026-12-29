import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { event, fakeCard, fakeGitHub, issue, loadBoardScript, loadServiceWorker } from "./helpers/sandbox.mjs";

const card = () => ({ i0: { issue: issue({ events: [event("QA Status", "Done", "samlee", "2026-12-01T00:00:00Z")] }) } });
const ok = (data, headers = {}) => ({ ok: true, status: 200, headers: { get: (h) => headers[h.toLowerCase()] ?? null }, json: async () => ({ data }) });
const storage = { token: "t", field: "QA Status", statuses: "Done" };
const status = (code) => ({ ok: false, status: code, headers: { get: () => null }, json: async () => ({}) });

describe("GitHub calls survive short hiccups", () => {
  test("a GitHub outage (503) is tried once more, then answers", async () => {
    let calls = 0;
    const fetch = async () => (++calls === 1 ? status(503) : ok(card()));
    const { send } = loadServiceWorker({ storage, fetch });
    const res = await send({ type: "lookup", keys: ["acme/web#1"] });
    assert.equal(res.error, undefined);
    assert.equal(res.result["acme/web#1"].login, "samlee");
    assert.equal(calls, 2);
  });

  test("a dropped connection is tried once more", async () => {
    let calls = 0;
    const fetch = async () => {
      if (++calls === 1) throw new TypeError("Failed to fetch");
      return ok(card());
    };
    const { send } = loadServiceWorker({ storage, fetch });
    const res = await send({ type: "lookup", keys: ["acme/web#1"] });
    assert.equal(res.result["acme/web#1"].login, "samlee");
    assert.equal(calls, 2);
  });

  test("two failures in a row give a plain message, and no third try", async () => {
    let calls = 0;
    const fetch = async () => {
      calls++;
      throw new TypeError("Failed to fetch");
    };
    const { send } = loadServiceWorker({ storage: { token: "t" }, fetch });
    const res = await send({ type: "lookup", keys: ["acme/web#1"] });
    assert.equal(res.error, "Could not reach GitHub. Check your connection.");
    assert.equal(calls, 2);
  });

  test("a second outage in a row is reported, after two tries", async () => {
    let calls = 0;
    const fetch = async () => {
      calls++;
      return status(502);
    };
    const { send } = loadServiceWorker({ storage, fetch });
    const res = await send({ type: "lookup", keys: ["acme/web#1"] });
    assert.equal(res.error, "GitHub API responded with HTTP 502.");
    assert.equal(calls, 2);
  });

  test("an answer that cannot be read is tried once more", async () => {
    let calls = 0;
    const fetch = async () => (++calls === 1 ? { ok: true, status: 200, headers: { get: () => null }, json: async () => { throw new SyntaxError("Unexpected end of JSON input"); } } : ok(card()));
    const { send } = loadServiceWorker({ storage, fetch });
    const res = await send({ type: "lookup", keys: ["acme/web#1"] });
    assert.equal(res.result["acme/web#1"].login, "samlee");
    assert.equal(calls, 2);
  });

  test("a rejected token is not tried again, and the settings page is told", async () => {
    let calls = 0;
    const session = {};
    const fetch = async () => {
      calls++;
      return status(401);
    };
    const { send } = loadServiceWorker({ storage: { token: "ghp_abcdef123456" }, session, fetch });
    const res = await send({ type: "lookup", keys: ["acme/web#1"] });
    assert.match(res.error, /rejected the token/);
    assert.equal(calls, 1);
    // Only the token's end is kept, so a newer token is never shown as rejected.
    assert.equal(session.tokenRejected, "123456");
  });
});

describe("a card that changed on screen", () => {
  test("is asked again at once, even inside the two-minute cache", async () => {
    const gh = fakeGitHub(() => card());
    const { send } = loadServiceWorker({ storage: { token: "t" }, fetch: gh.fetch });
    await send({ type: "lookup", keys: ["acme/web#1"] });
    await send({ type: "lookup", keys: ["acme/web#1"], fresh: ["acme/web#1"] });
    assert.equal(gh.calls.length, 2);
  });

  test("only cards on the board count, at most 10 at a time", async () => {
    const keys = Array.from({ length: 15 }, (_, i) => `acme/web#${i + 1}`);
    const gh = fakeGitHub((q, v) => Object.fromEntries(Object.keys(v).filter((k) => k.startsWith("n")).map((k) => [`i${k.slice(1)}`, card().i0])));
    const { send } = loadServiceWorker({ storage: { token: "t" }, fetch: gh.fetch });
    await send({ type: "lookup", keys });
    const before = gh.calls.length;
    await send({ type: "lookup", keys, fresh: [...keys, "other/repo#9"] });
    const asked = gh.calls.slice(before).flatMap((c) => Object.keys(c.variables).filter((k) => k.startsWith("n")));
    assert.equal(asked.length, 10);
  });

  test("without changes nothing extra is asked", async () => {
    const gh = fakeGitHub(() => card());
    const { send } = loadServiceWorker({ storage: { token: "t" }, fetch: gh.fetch });
    await send({ type: "lookup", keys: ["acme/web#1"] });
    await send({ type: "lookup", keys: ["acme/web#1"], fresh: [] });
    assert.equal(gh.calls.length, 1);
  });
});

describe("connecting GitHub", () => {
  test("returns the login and name, and clears an earlier rejection", async () => {
    const session = { tokenRejected: true };
    const { send } = loadServiceWorker({ session, fetch: async () => ok({ viewer: { login: "samlee", name: "Sam Lee" } }) });
    const res = await send({ type: "testToken", token: "t" });
    assert.equal(res.login, "samlee");
    assert.equal(res.name, "Sam Lee");
    assert.equal(res.missing, "");
    assert.equal(session.tokenRejected, undefined);
  });

  test("a classic token without project access is pointed out", async () => {
    const { send } = loadServiceWorker({ fetch: async () => ok({ viewer: { login: "samlee" } }, { "x-oauth-scopes": "repo, read:org" }) });
    assert.equal((await send({ type: "testToken", token: "t" })).missing, "read:project");
  });

  test("a classic token with project access, or a fine-grained one, is fine", async () => {
    const classic = loadServiceWorker({ fetch: async () => ok({ viewer: { login: "a" } }, { "x-oauth-scopes": "repo, read:project" }) });
    assert.equal((await classic.send({ type: "testToken", token: "t" })).missing, "");
    const fine = loadServiceWorker({ fetch: async () => ok({ viewer: { login: "a" } }) });
    assert.equal((await fine.send({ type: "testToken", token: "t" })).missing, "");
  });

  test("a token whose scope list is empty is not warned about", async () => {
    const { send } = loadServiceWorker({ fetch: async () => ok({ viewer: { login: "a" } }, { "x-oauth-scopes": "" }) });
    assert.equal((await send({ type: "testToken", token: "t" })).missing, "");
  });

  test("a bad token says so", async () => {
    const { send } = loadServiceWorker({ fetch: async () => status(401) });
    const res = await send({ type: "testToken", token: "t" });
    assert.match(res.error, /rejected this token/);
    assert.equal(res.rejected, true);
  });

  test("saving who is connected keeps the card cache", async () => {
    const gh = fakeGitHub(() => card());
    const { send, browser } = loadServiceWorker({ storage: { token: "t" }, fetch: gh.fetch });
    await send({ type: "lookup", keys: ["acme/web#1"] });
    for (const fn of browser.api.storage.onChanged.fns) fn({ account: { newValue: { login: "samlee" } } }, "local");
    await send({ type: "lookup", keys: ["acme/web#1"] });
    assert.equal(gh.calls.length, 1);
  });
});

describe("the board when the extension or GitHub hiccups", () => {
  test("a failed answer keeps the badges already drawn", async () => {
    const card = fakeCard();
    card.dataset.qgtSig = "drawn";
    const answers = [{ result: {} }, { error: "GitHub rate limit reached. Try again in a few minutes.", result: {} }];
    const { context, added } = loadBoardScript({ cards: [card], sendMessage: async () => answers.shift() });
    await context.scanOnce();
    assert.equal(card.dataset.qgtSig, "drawn");
    assert.match(added["qgt-notice"].textContent, /rate limit/);
  });

  test("a dropped message is tried again quietly, and only the fourth failure in a row is shown", async () => {
    const { context, added } = loadBoardScript({ cards: [fakeCard()], sendMessage: async () => { throw new Error("Could not establish connection. Receiving end does not exist."); } });
    for (let i = 0; i < 3; i++) await context.scanOnce();
    assert.equal(added["qgt-notice"], undefined);
    await context.scanOnce();
    assert.match(added["qgt-notice"].textContent, /lost contact/);
  });

  test("a reloaded extension asks for a page reload at once", async () => {
    const { context, browser, added } = loadBoardScript({ cards: [fakeCard()], sendMessage: async () => { throw new Error("Extension context invalidated."); } });
    delete browser.api.runtime.id;
    await context.scanOnce();
    assert.match(added["qgt-notice"].textContent, /extension was updated/);
  });
});


describe("settings dropdowns", () => {
  test("the board's own link comes with the choices, so a user's project gets the right link", async () => {
    const url = "https://github.com/users/samlee/projects/3";
    const gh = fakeGitHub((q) => (q.includes("items(first: 100") ? { organization: null, user: { projectV2: { url, items: { pageInfo: { hasNextPage: false }, nodes: [] } } } } : {}));
    const { send } = loadServiceWorker({ storage: { token: "t", project: "samlee/3" }, fetch: gh.fetch });
    assert.equal((await send({ type: "suggestions" })).url, url);
  });
});

describe("rate limits and failed batches", () => {
  const limited = (headers) => ({ ok: false, status: 403, headers: { get: (h) => headers[h.toLowerCase()] ?? null }, json: async () => ({}) });

  test("a rate limit pauses every call until GitHub's reset time", async () => {
    let calls = 0;
    const reset = String(Math.floor(Date.now() / 1000) + 600);
    const fetch = async () => {
      calls++;
      return limited({ "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset });
    };
    const { send } = loadServiceWorker({ storage, fetch });
    assert.match((await send({ type: "lookup", keys: ["acme/web#1"] })).error, /rate limit reached\. Trying again at/);
    assert.match((await send({ type: "lookup", keys: ["acme/web#1"], fresh: ["acme/web#1"] })).error, /rate limit/);
    assert.equal(calls, 1);
  });

  test("a rate limit GitHub reports inside the answer pauses too", async () => {
    let calls = 0;
    const fetch = async () => {
      calls++;
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }] }) };
    };
    const { send } = loadServiceWorker({ storage, fetch });
    assert.match((await send({ type: "lookup", keys: ["acme/web#1"] })).error, /rate limit/);
    await send({ type: "lookup", keys: ["acme/web#1"] });
    assert.equal(calls, 1);
  });

  test("a 403 that is not a rate limit says so, and pauses nothing", async () => {
    let calls = 0;
    const fetch = async () => (++calls === 1 ? limited({}) : ok(card()));
    const { send } = loadServiceWorker({ storage, fetch });
    assert.match((await send({ type: "lookup", keys: ["acme/web#1"] })).error, /refused the request \(403\).*single sign-on/);
    assert.equal((await send({ type: "lookup", keys: ["acme/web#1"] })).result["acme/web#1"].login, "samlee");
  });

  test("a secondary rate limit, told only in the message, pauses too", async () => {
    let calls = 0;
    const fetch = async () => {
      calls++;
      return { ok: false, status: 403, headers: { get: () => null }, json: async () => ({ message: "You have exceeded a secondary rate limit." }) };
    };
    const { send } = loadServiceWorker({ storage, fetch });
    assert.match((await send({ type: "lookup", keys: ["acme/web#1"] })).error, /rate limit reached/);
    await send({ type: "lookup", keys: ["acme/web#1"] });
    assert.equal(calls, 1);
  });

  test("a secondary limit waits as long as GitHub says, not until the hourly reset", async () => {
    const reset = String(Math.floor(Date.now() / 1000) + 3000);
    const fetch = async () => limited({ "retry-after": "60", "x-ratelimit-remaining": "4990", "x-ratelimit-reset": reset });
    const { send } = loadServiceWorker({ storage, fetch });
    const { error } = await send({ type: "lookup", keys: ["acme/web#1"] });
    const inAMinute = new Date(Date.now() + 60_000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const inTwo = new Date(Date.now() + 120_000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    assert.ok(error.endsWith(`${inAMinute}.`) || error.endsWith(`${inTwo}.`), error);
  });

  test("after a failure no more batches are sent", async () => {
    const keys = Array.from({ length: 60 }, (_, i) => `acme/web#${i + 1}`);
    let calls = 0;
    // The first batch fails at once; the other three running beside it answer a little later.
    const fetch = async (url, init) => {
      if (++calls === 1) return status(401);
      await new Promise((r) => setTimeout(r, 20));
      const ns = Object.keys(JSON.parse(init.body).variables).filter((k) => k.startsWith("n"));
      return ok(Object.fromEntries(ns.map((k) => [`i${k.slice(1)}`, card().i0])));
    };
    const { send } = loadServiceWorker({ storage, fetch });
    const res = await send({ type: "lookup", keys });
    assert.match(res.error, /rejected the token/);
    // 6 batches: the 3 already running finish and are kept, the last 2 are never sent.
    assert.equal(calls, 4);
    assert.equal(Object.keys(res.result).length, 30);
  });

  test("one failed batch keeps the answers of the others, and only the rest is asked again", async () => {
    const keys = Array.from({ length: 15 }, (_, i) => `acme/web#${i + 1}`);
    const asked = [];
    let failing = true;
    const fetch = async (url, init) => {
      const { variables } = JSON.parse(init.body);
      const ns = Object.keys(variables).filter((k) => k.startsWith("n"));
      asked.push(ns.length);
      if (failing && ns.length === 5) return status(502);
      return ok(Object.fromEntries(ns.map((k) => [`i${k.slice(1)}`, card().i0])));
    };
    const { send } = loadServiceWorker({ storage, fetch });
    const first = await send({ type: "lookup", keys });
    assert.match(first.error, /HTTP 502/);
    assert.equal(Object.keys(first.result).length, 10);
    failing = false;
    asked.length = 0;
    const second = await send({ type: "lookup", keys });
    assert.equal(second.error, undefined);
    assert.equal(Object.keys(second.result).length, 15);
    assert.deepEqual(asked, [5]);
  });
});

describe("a move GitHub has not logged yet", () => {
  const now = new Date().toISOString();
  const pendingCard = () => ({ i0: { issue: { ...issue({ events: [event("QA Status", "Todo", "samlee", "2026-12-01T00:00:00Z")], fields: { "QA Status": "In progress" } }), updatedAt: now } } });

  test("is kept only briefly, then asked again", async () => {
    const gh = fakeGitHub(() => pendingCard());
    let t = Date.now();
    const { send } = loadServiceWorker({ storage, fetch: gh.fetch, now: () => t });
    const res = await send({ type: "lookup", keys: ["acme/web#1"] });
    assert.equal(res.result["acme/web#1"].pending, true);
    assert.equal(res.result["acme/web#1"].login, null);
    t += 10_000;
    await send({ type: "lookup", keys: ["acme/web#1"] });
    assert.equal(gh.calls.length, 1);
    t += 6_000;
    await send({ type: "lookup", keys: ["acme/web#1"] });
    assert.equal(gh.calls.length, 2);
  });

  test("a normal answer is reused for two minutes", async () => {
    const gh = fakeGitHub(() => card());
    let t = Date.now();
    const { send } = loadServiceWorker({ storage, fetch: gh.fetch, now: () => t });
    await send({ type: "lookup", keys: ["acme/web#1"] });
    t += 100_000;
    await send({ type: "lookup", keys: ["acme/web#1"] });
    assert.equal(gh.calls.length, 1);
  });
});
