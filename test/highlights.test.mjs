import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { event, issue, loadServiceWorker } from "./helpers/sandbox.mjs";

const { context } = loadServiceWorker();
const settings = (over = {}) => ({
  field: "QA Status",
  customerField: "Customer",
  customerLabel: "",
  priorityField: "Priority",
  criticalPriority: "P0",
  ...over,
});
const summarize = (i, s = settings()) => JSON.parse(JSON.stringify(context.summarize(i, s)));

describe("who set the status", () => {
  test("takes the latest change of the tracked field only", () => {
    const i = issue({
      events: [
        event("QA Status", "Todo", "alice", "2026-12-01T10:00:00Z", "added"),
        event("QA Status", "In progress", "bob", "2026-12-02T10:00:00Z"),
        event("Stage", "Done", "carol", "2026-12-03T10:00:00Z"),
      ],
    });
    assert.deepEqual(summarize(i), { status: "In progress", login: "bob", at: "2026-12-02T10:00:00Z", customer: null, critical: null, tags: [] });
  });

  test("a first value set through IssueFieldAddedEvent counts", () => {
    const i = issue({ events: [event("QA Status", "No QA needed", "alice", "2026-12-01T10:00:00Z", "added")] });
    assert.equal(summarize(i).status, "No QA needed");
  });

  test("field names match case-insensitively", () => {
    const i = issue({ events: [event("qa status", "Done", "alice", "2026-12-01T10:00:00Z")] });
    assert.equal(summarize(i).status, "Done");
  });

  test("no event for the field means no status", () => {
    const i = issue({ events: [event("Stage", "Done", "carol", "2026-12-03T10:00:00Z")] });
    assert.equal(summarize(i).status, null);
  });
});

describe("customer highlight", () => {
  test("the Customer field gives the customer name", () => {
    assert.equal(summarize(issue({ fields: { Customer: { text: "Globex" } } })).customer, "Globex");
  });

  test("an empty Customer field is not a customer issue", () => {
    assert.equal(summarize(issue({ fields: { Customer: { text: "   " } } })).customer, null);
  });

  test("the label is ignored while no label is configured", () => {
    assert.equal(summarize(issue({ labels: ["kind/customer-request"] })).customer, null);
  });

  test("a configured label marks the issue when the field is empty", () => {
    const s = settings({ customerLabel: "kind/customer-request" });
    assert.equal(summarize(issue({ labels: ["Kind/Customer-Request"] }), s).customer, true);
  });

  test("the field name wins over the label", () => {
    const s = settings({ customerLabel: "kind/customer-request" });
    const i = issue({ fields: { Customer: { text: "Initech" } }, labels: ["kind/customer-request"] });
    assert.equal(summarize(i, s).customer, "Initech");
  });

  test("clearing the field name turns the highlight off", () => {
    assert.equal(summarize(issue({ fields: { Customer: { text: "Initech" } } }), settings({ customerField: "" })).customer, null);
  });
});

describe("critical highlight", () => {
  test("P0 matches by prefix", () => {
    assert.equal(summarize(issue({ fields: { Priority: "P0: Critical" } })).critical, "P0: Critical");
  });

  test("P1 is not critical", () => {
    assert.equal(summarize(issue({ fields: { Priority: "P1: Must Have" } })).critical, null);
  });

  test("the prefix matches case-insensitively", () => {
    assert.equal(summarize(issue({ fields: { Priority: "p0 - urgent" } })).critical, "p0 - urgent");
  });

  test("another configured value works, for example P1", () => {
    assert.equal(summarize(issue({ fields: { Priority: "P1: Must Have" } }), settings({ criticalPriority: "P1" })).critical, "P1: Must Have");
  });

  test("an empty value turns the highlight off", () => {
    assert.equal(summarize(issue({ fields: { Priority: "P0: Critical" } }), settings({ criticalPriority: "" })).critical, null);
  });

  test("no priority field on the issue is not critical", () => {
    assert.equal(summarize(issue()).critical, null);
  });
});

describe("your own highlights", () => {
  const rules = (list) => context.parseRules(list);
  const withRules = (list) => settings({ rules: rules(list) });

  test("a label rule tags the card, case-insensitively", () => {
    const s = withRules([{ match: "kind/highlight", text: "Highlight", color: "#0ea5e9" }]);
    assert.deepEqual(summarize(issue({ labels: ["Kind/Highlight"] }), s).tags, [{ text: "Highlight", color: "#0ea5e9" }]);
  });

  test("a field rule matches the whole value", () => {
    const s = withRules([{ match: "Priority = P1: Must Have", text: "P1", color: "#eab308" }]);
    assert.deepEqual(summarize(issue({ fields: { Priority: "p1: must have" } }), s).tags, [{ text: "P1", color: "#eab308" }]);
    assert.deepEqual(summarize(issue({ fields: { Priority: "P2: Should Have" } }), s).tags, []);
  });

  test("every matching rule adds a tag, in the order of the settings", () => {
    const s = withRules([
      { match: "kind/security", text: "Security", color: "#ec4899" },
      { match: "kind/highlight", text: "Highlight", color: "#0ea5e9" },
    ]);
    const tags = summarize(issue({ labels: ["kind/highlight", "kind/security"] }), s).tags;
    assert.deepEqual(tags.map((x) => x.text), ["Security", "Highlight"]);
  });

  test("an empty tag text falls back to the label or the value", () => {
    const list = JSON.parse(JSON.stringify(rules([{ match: "kind/highlight" }, { match: "Team = Umbrella" }])));
    assert.equal(list[0].text, "kind/highlight");
    assert.equal(list[1].text, "Umbrella");
  });

  test("rows without a match are dropped and a bad colour gets the default", () => {
    const list = JSON.parse(JSON.stringify(rules([{ match: "  ", text: "x" }, { match: "kind/bug", color: "red" }])));
    assert.equal(list.length, 1);
    assert.equal(list[0].color, "#8b5cf6");
  });

  test("anything that is not a list means no rules", () => {
    assert.equal(rules("kind/highlight").length, 0);
    assert.equal(rules(undefined).length, 0);
  });
});
