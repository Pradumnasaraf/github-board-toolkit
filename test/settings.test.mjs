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
    assert.equal(s.customerField, "Customer");
    assert.equal(s.customerLabel, "");
    assert.equal(s.criticalPriority, "P0");
    assert.deepEqual(plain(s.names), {});
    assert.equal(s.basketFilter, "");
    assert.deepEqual(plain(s.rules), []);
  });

  test("stored highlight rules reach the settings", async () => {
    const { context } = loadServiceWorker({ storage: { highlights: [{ target: "Decisions", op: "not", value: "Approved", text: "", color: "#0ea5e9" }] } });
    const s = plain(await context.getSettings());
    assert.deepEqual(s.rules, [{ target: "field", field: "Decisions", value: "Approved", not: true, text: "Not Approved", color: "#0ea5e9" }]);
  });

  test("stored values win, including empty ones that turn a highlight off", async () => {
    const { context } = loadServiceWorker({
      storage: { statuses: "Ready, Blocked", project: "acme/7", criticalPriority: "", basketFilter: "" },
    });
    const s = plain(await context.getSettings());
    assert.deepEqual(s.statuses, ["Ready", "Blocked"]);
    assert.equal(s.owner, "acme");
    assert.equal(s.number, 7);
    assert.equal(s.criticalPriority, "");
    assert.equal(s.basketFilter, "");
  });

  test("all three features are on by default", async () => {
    const { context } = loadServiceWorker({ storage: {} });
    assert.deepEqual(plain((await context.getSettings()).features), { badges: true, copy: true });
  });

  test("Card colours off clears every colour, including your own rules", async () => {
    const { context } = loadServiceWorker({ storage: { coloursOn: false, customerLabel: "kind/customer-request", highlights: [{ target: "Label", value: "kind/bug" }] } });
    const s = plain(await context.getSettings());
    assert.equal(s.customerField, "");
    assert.equal(s.customerLabel, "");
    assert.equal(s.criticalPriority, "");
    assert.deepEqual(s.rules, []);
  });

  test("badges and the copy button can be switched off", async () => {
    const { context } = loadServiceWorker({ storage: { badgesOn: false, copyOn: false } });
    assert.deepEqual(plain((await context.getSettings()).features), { badges: false, copy: false });
  });

  test("switching a highlight off clears its fields", async () => {
    const { context } = loadServiceWorker({ storage: { customerOn: false, criticalOn: false } });
    const s = plain(await context.getSettings());
    assert.equal(s.customerField, "");
    assert.equal(s.customerLabel, "");
    assert.equal(s.priorityField, "");
    assert.equal(s.criticalPriority, "");
  });
});
