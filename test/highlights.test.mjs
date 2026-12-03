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
    assert.deepEqual(summarize(i), { status: "In progress", login: "bob", at: "2026-12-02T10:00:00Z", customer: null, critical: null });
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
