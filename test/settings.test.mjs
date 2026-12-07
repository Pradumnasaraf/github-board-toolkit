import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { loadServiceWorker } from "./helpers/sandbox.mjs";

const plain = (v) => JSON.parse(JSON.stringify(v));

describe("display names", () => {
  const { context } = loadServiceWorker();
  const parse = (raw) => plain(context.parseNames(raw));

  test("reads login, name and colour", () => {
    assert.deepEqual(parse("SamLee = Sam #38bdf8"), { samlee: { name: "Sam", color: "#38bdf8" } });
  });

  test("colour is optional", () => {
    assert.deepEqual(parse("alexk = Alex"), { alexk: { name: "Alex", color: null } });
  });

  test("accepts @login, a colon, extra spaces and short hex colours", () => {
    assert.deepEqual(parse("  @Someone :  Some One   #abc "), { someone: { name: "Some One", color: "#abc" } });
  });

  test("a colour alone keeps the login as the name", () => {
    assert.deepEqual(parse("bob = #ff0000"), { bob: { name: "bob", color: "#ff0000" } });
  });

  test("logins match case-insensitively", () => {
    assert.ok(parse("SAMLEE = Sam").samlee);
  });

  test("ignores blank and malformed lines", () => {
    assert.deepEqual(parse("\n# comment\nno separator here\n = missing login\nok = Fine"), { ok: { name: "Fine", color: null } });
  });

  test("several people, one per line", () => {
    assert.deepEqual(Object.keys(parse("a = A\nb = B #111\nc = C")), ["a", "b", "c"]);
  });
});

describe("settings defaults", () => {
  test("empty storage falls back to the shared defaults", async () => {
    const { context } = loadServiceWorker({ storage: {} });
    const s = plain(await context.getSettings());
    assert.equal(s.field, "Status");
    assert.deepEqual(s.statuses, ["In progress"]);
    assert.equal(s.owner, "");
    assert.equal(s.number, null); // NaN after the JSON round trip: no board until the user sets one
    assert.deepEqual(plain(s.names), {});
    assert.equal(s.basketFilter, "");
    assert.deepEqual(plain(s.rules), []);
  });

  test("stored highlight rules reach the settings", async () => {
    const { context } = loadServiceWorker({ storage: { highlights: [{ target: "Decisions", op: "not", value: "Approved", text: "", color: "#0ea5e9" }] } });
    const s = plain(await context.getSettings());
    assert.deepEqual(s.rules, [{ target: "field", field: "Decisions", op: "not", value: "Approved", text: "Not Approved", color: "#0ea5e9", showValue: false }]);
  });

  test("stored values win", async () => {
    const { context } = loadServiceWorker({
      storage: { statuses: "Ready, Blocked", project: "acme/7", basketFilter: "" },
    });
    const s = plain(await context.getSettings());
    assert.deepEqual(s.statuses, ["Ready", "Blocked"]);
    assert.equal(s.owner, "acme");
    assert.equal(s.number, 7);
    assert.equal(s.basketFilter, "");
  });

  test("Who worked on it reads the watched logins, without @, in lower case", async () => {
    const { context } = loadServiceWorker({ storage: { track: "activity", watch: "@AlexK, samlee" } });
    const s = plain(await context.getSettings());
    assert.deepEqual([s.track, s.watch], ["activity", ["alexk", "samlee"]]);
  });

  test("a fresh install shows Who set the status, with the default points and no recent bonus", async () => {
    const { context } = loadServiceWorker({ storage: {} });
    const s = plain(await context.getSettings());
    assert.deepEqual([s.track, s.watch, s.weights, s.recent], ["field", [], { comments: 1, move: 1, assign: 1, close: 1, open: 0, labels: 0, fields: 0 }, false]);
  });

  test("stored points and the recent bonus reach the settings", async () => {
    const { context } = loadServiceWorker({ storage: { track: "activity", watch: "alexk", activityWeights: { comments: 2, labels: 1 }, activityRecent: true } });
    const s = plain(await context.getSettings());
    assert.deepEqual([s.weights.comments, s.weights.labels, s.weights.move, s.recent], [2, 1, 1, true]);
  });

  test("field mode watches nobody", async () => {
    const { context } = loadServiceWorker({ storage: { track: "field", watch: "alexk" } });
    assert.deepEqual(plain((await context.getSettings()).watch), []);
  });

  test("every feature but My cards and Fix in image is on by default", async () => {
    const { context } = loadServiceWorker({ storage: {} });
    assert.deepEqual(plain((await context.getSettings()).features), { badges: true, cards: false, copy: true, images: false });
  });

  test("Card colours off clears every rule, old Customer and P0 settings included", async () => {
    const { context } = loadServiceWorker({ storage: { coloursOn: false, customerOn: true, customerLabel: "kind/customer-request", highlights: [{ target: "Label", value: "kind/bug" }] } });
    assert.deepEqual(plain((await context.getSettings()).rules), []);
  });

  test("old Customer and P0 settings work as the first rules until saved again", async () => {
    const { context } = loadServiceWorker({ storage: { customerOn: true, criticalOn: true, highlights: [{ target: "Label", value: "kind/bug" }] } });
    assert.deepEqual(plain((await context.getSettings()).rules).map((r) => r.text), ["P0", "Customer", "kind/bug"]);
  });

  test("badges, My cards and the copy button can be switched off", async () => {
    const { context } = loadServiceWorker({ storage: { badgesOn: false, cardsOn: false, copyOn: false } });
    assert.deepEqual(plain((await context.getSettings()).features), { badges: false, cards: false, copy: false, images: false });
  });

});
