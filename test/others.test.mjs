import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { event, fakeGitHub, issue, loadBoardScript, loadServiceWorker } from "./helpers/sandbox.mjs";

const answer = () => fakeGitHub((q) => (q.includes("viewer") ? { viewer: { login: "sam" } } : { i0: { issue: issue({ events: [event("Status", "In progress", "alex", "2026-12-01T00:00:00Z")] }) } }));

describe("others' cards on the board", () => {
  const { context } = loadBoardScript();
  const taken = (info, me = "sam", track = "field") => context.takenByOthers(info, ["In progress", "Review"], track, me);

  test("Who set the status: a card someone else set to one of your statuses", () => {
    assert.equal(taken({ status: "In progress", login: "Alex" }), true);
    assert.equal(taken({ status: "review", login: "alex" }), true);
  });

  test("your own cards, cards in other statuses and unanswered cards stay", () => {
    assert.equal(taken({ status: "In progress", login: "SAM" }), false);
    assert.equal(taken({ status: "Done", login: "alex" }), false);
    assert.equal(taken({ status: "In progress", login: null }), false);
    assert.equal(taken(undefined), false);
  });

  test("without your login nothing is faded or hidden", () => {
    assert.equal(taken({ status: "In progress", login: "alex" }, ""), false);
  });

  test("Who worked on it: cards others worked on, unless you did too", () => {
    assert.equal(taken({ people: [{ login: "alex" }] }, "sam", "activity"), true);
    assert.equal(taken({ people: [{ login: "alex" }, { login: "Sam" }] }, "sam", "activity"), false);
    assert.equal(taken({ people: [] }, "sam", "activity"), false);
  });
});

describe("others' cards setting", () => {
  test("is Visible by default, and the board gets no login then", async () => {
    const gh = answer();
    const { context, send } = loadServiceWorker({ storage: { token: "t" }, fetch: gh.fetch });
    assert.equal((await context.getSettings()).others, "show");
    const res = await send({ type: "lookup", keys: ["acme-labs/api#1"] });
    assert.equal(res.others, undefined);
    assert.equal(res.me, undefined);
    assert.ok(!gh.calls.some((c) => c.query.includes("viewer")));
  });

  test("Faded or Hidden sends the saved login, without asking GitHub who you are", async () => {
    const gh = answer();
    const { send } = loadServiceWorker({ storage: { token: "t", others: "hide", account: { login: "sam" } }, fetch: gh.fetch });
    const res = await send({ type: "lookup", keys: ["acme-labs/api#1"] });
    assert.equal(res.others, "hide");
    assert.equal(res.me, "sam");
    assert.ok(!gh.calls.some((c) => c.query.includes("viewer")));
  });

  test("with no saved account it asks GitHub once", async () => {
    const gh = answer();
    const { send } = loadServiceWorker({ storage: { token: "t", others: "fade" }, fetch: gh.fetch });
    assert.equal((await send({ type: "lookup", keys: ["acme-labs/api#1"] })).me, "sam");
    await send({ type: "lookup", keys: ["acme-labs/api#2"] });
    assert.equal(gh.calls.filter((c) => c.query.includes("viewer")).length, 1);
  });

  test("an unknown value falls back to Visible", async () => {
    const { context } = loadServiceWorker({ storage: { others: "sideways" } });
    assert.equal((await context.getSettings()).others, "show");
  });

  test("changing it keeps the cached cards, so the board asks GitHub nothing again", async () => {
    const gh = answer();
    const { send, browser } = loadServiceWorker({ storage: { token: "t", account: { login: "sam" } }, fetch: gh.fetch });
    await send({ type: "lookup", keys: ["acme-labs/api#1"] });
    const before = gh.calls.length;
    browser.store.others = "hide";
    browser.api.storage.onChanged.fns.forEach((fn) => fn({ others: { newValue: "hide" } }, "local"));
    const res = await send({ type: "lookup", keys: ["acme-labs/api#1"] });
    assert.equal(gh.calls.length, before);
    assert.equal(res.others, "hide");
  });
});
