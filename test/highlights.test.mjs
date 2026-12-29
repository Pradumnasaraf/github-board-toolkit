import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { event, issue, loadServiceWorker } from "./helpers/sandbox.mjs";

const { context } = loadServiceWorker();
const settings = (over = {}) => ({ field: "QA Status", rules: [], ...over });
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
    assert.deepEqual(summarize(i), { status: "In progress", login: "bob", name: null, at: "2026-12-02T10:00:00Z", changedAt: "2026-12-02T10:00:00Z", tags: [] });
  });

  test("a first value set through IssueFieldAddedEvent counts", () => {
    const i = issue({ events: [event("QA Status", "No QA needed", "alice", "2026-12-01T10:00:00Z", "added")] });
    assert.equal(summarize(i).status, "No QA needed");
  });

  test("field names match case-insensitively", () => {
    const i = issue({ events: [event("qa status", "Done", "alice", "2026-12-01T10:00:00Z")] });
    assert.equal(summarize(i).status, "Done");
  });

  test("a first value GitHub logged blank takes the current value", () => {
    const i = issue({
      events: [event("QA Status", null, "alice", "2026-12-29T06:27:16Z", "added")],
      fields: { "QA Status": "In progress" },
    });
    assert.deepEqual(summarize(i), { status: "In progress", login: "alice", name: null, at: "2026-12-29T06:27:16Z", changedAt: "2026-12-29T06:27:16Z", tags: [] });
  });

  test("a blank event that is not the latest stays blank", () => {
    const i = issue({
      events: [
        event("QA Status", null, "alice", "2026-12-01T10:00:00Z", "added"),
        event("QA Status", "Done", "bob", "2026-12-02T10:00:00Z"),
      ],
      fields: { "QA Status": "Done" },
    });
    assert.equal(summarize(i).login, "bob");
  });

  test("following an issue field asks for the current values", () => {
    assert.match(context.issueFields([], [], undefined, "QA Status"), /issueFieldValues/);
    assert.doesNotMatch(context.issueFields([], [], undefined, "Status"), /issueFieldValues/);
  });

  test("a current value the history does not show yet is pending, with no person", () => {
    const recent = new Date().toISOString();
    const moved = { ...issue({ events: [event("QA Status", "Todo", "alice", "2026-12-01T10:00:00Z")], fields: { "QA Status": "In progress" } }), updatedAt: recent };
    assert.deepEqual(summarize(moved), { status: "In progress", login: null, pending: true, tags: [] });
    const none = { ...issue({ fields: { "QA Status": "In progress" } }), updatedAt: recent };
    assert.deepEqual(summarize(none), { status: "In progress", login: null, pending: true, tags: [] });
  });

  test("an old mismatch is not pending, so it is not asked over and over", () => {
    const i = { ...issue({ events: [event("QA Status", "Todo", "alice", "2026-12-01T10:00:00Z")], fields: { "QA Status": "In progress" } }), updatedAt: "2026-12-01T11:00:00Z" };
    assert.deepEqual(summarize(i), { status: "In progress", login: null, tags: [] });
  });

  test("a cleared field has no status and no person", () => {
    const i = issue({
      events: [
        event("QA Status", "In progress", "alice", "2026-12-01T10:00:00Z"),
        { __typename: "IssueFieldRemovedEvent", createdAt: "2026-12-02T10:00:00Z", actor: { login: "bob" }, issueField: { name: "QA Status" } },
      ],
    });
    assert.deepEqual(summarize(i), { status: null, changedAt: "2026-12-02T10:00:00Z", tags: [] });
  });

  test("a missing current value is never read as cleared", () => {
    const i = issue({ events: [event("QA Status", "In progress", "alice", "2026-12-01T10:00:00Z")], fields: { Customer: { text: "Globex" } } });
    assert.equal(summarize(i).login, "alice");
  });

  test("no event for the field means no status", () => {
    const i = issue({ events: [event("Stage", "Done", "carol", "2026-12-03T10:00:00Z")] });
    assert.equal(summarize(i).status, null);
  });
});

describe("the board's own Status column", () => {
  const moved = (status, login, at, owner = "acme-labs", number = 7) => ({ createdAt: at, status, actor: { login }, project: { number, owner: { login: owner } } });
  const onBoard = (over = {}) => settings({ field: "Status", owner: "acme-labs", number: 7, ...over });

  test("a Status change on this board says who moved the card", () => {
    const i = issue({ events: [moved("Todo", "alexk", "2026-12-01T10:00:00Z"), moved("In progress", "samlee", "2026-12-02T10:00:00Z")] });
    const r = summarize(i, onBoard());
    assert.deepEqual([r.status, r.login, r.at], ["In progress", "samlee", "2026-12-02T10:00:00Z"]);
  });

  test("Status changes on other boards are ignored", () => {
    const i = issue({ events: [moved("In progress", "samlee", "2026-12-02T10:00:00Z", "acme-labs", 9), moved("Done", "alexk", "2026-12-03T10:00:00Z", "globex", 7)] });
    assert.equal(summarize(i, onBoard()).status, null);
  });

  test("an issue field setting ignores the board's Status column", () => {
    const i = issue({ events: [event("QA Status", "Todo", "alexk", "2026-12-01T10:00:00Z"), moved("Done", "samlee", "2026-12-05T10:00:00Z")] });
    assert.equal(summarize(i, onBoard({ field: "QA Status" })).status, "Todo");
  });

  test("events that arrive out of order still give the latest change", () => {
    const i = issue({ events: [moved("Done", "alexk", "2026-12-04T10:00:00Z"), moved("In progress", "samlee", "2026-12-02T10:00:00Z")] });
    assert.equal(summarize(i, onBoard()).status, "Done");
  });
});

describe("changes made by bots", () => {
  const moved = (status, login, at, type = "User") => ({ createdAt: at, status, actor: { __typename: type, login }, project: { number: 7, owner: { login: "acme-labs" } } });
  const onBoard = settings({ field: "Status", owner: "acme-labs", number: 7 });

  test("a status only a bot set gives no badge person", () => {
    const i = issue({ events: [moved("Inbox", "github-project-automation", "2026-12-08T07:49:07Z", "Bot")] });
    assert.deepEqual(summarize(i, onBoard), { status: "Inbox", login: null, changedAt: "2026-12-08T07:49:07Z", tags: [] });
  });

  test("the badge goes to the last person who set the current status", () => {
    const i = issue({
      events: [
        moved("Inbox", "github-project-automation", "2026-12-01T10:00:00Z", "Bot"),
        moved("In progress", "samlee", "2026-12-02T10:00:00Z"),
        moved("In progress", "release-bot", "2026-12-03T10:00:00Z", "Bot"),
      ],
    });
    const r = summarize(i, onBoard);
    assert.deepEqual([r.status, r.login, r.at], ["In progress", "samlee", "2026-12-02T10:00:00Z"]);
  });

  test("a bot moving the card on keeps the new status, without the earlier person", () => {
    const i = issue({ events: [moved("In progress", "samlee", "2026-12-02T10:00:00Z"), moved("Done", "github-project-automation", "2026-12-03T10:00:00Z", "Bot")] });
    assert.deepEqual(summarize(i, onBoard), { status: "Done", login: null, changedAt: "2026-12-03T10:00:00Z", tags: [] });
  });

  test("the query asks GitHub who is a bot", () => {
    assert.match(context.issueFields(), /actor \{ __typename login/);
  });
});

describe("who set the status: name", () => {
  test("the first word of the GitHub name comes along for the badge", () => {
    const e = event("QA Status", "In progress", "samlee", "2026-12-02T10:00:00Z");
    e.actor.name = "Sam Lee";
    assert.equal(summarize(issue({ events: [e] })).name, "Sam");
  });
});

describe("card colour rules", () => {
  const tagsOf = (i, list) => summarize(i, settings({ rules: context.parseRules(list) })).tags;
  const customer = { target: "Customer", op: "any", text: "Customer", color: "#f97316" };
  const p0 = { target: "Priority", op: "starts", value: "P0", text: "P0", color: "#dc2626" };

  test("has any value adds the card's own value to the tag", () => {
    assert.deepEqual(tagsOf(issue({ fields: { Customer: { text: "Globex" } } }), [customer]), [{ text: "Customer · Globex", color: "#f97316", value: "Globex" }]);
  });

  test("has any value skips an empty field", () => {
    assert.deepEqual(tagsOf(issue({ fields: { Customer: { text: "   " } } }), [customer]), []);
    assert.deepEqual(tagsOf(issue(), [customer]), []);
  });

  test("starts with matches the start of the value, case-insensitively", () => {
    assert.equal(tagsOf(issue({ fields: { Priority: "p0 - urgent" } }), [p0]).length, 1);
    assert.equal(tagsOf(issue({ fields: { Priority: "P1: Must Have" } }), [p0]).length, 0);
    assert.equal(tagsOf(issue(), [p0]).length, 0);
  });

  test("the first matching rule comes first, so it colours the border", () => {
    const i = issue({ fields: { Priority: "P0: Critical", Customer: { text: "Initech" } } });
    assert.deepEqual(tagsOf(i, [p0, customer]).map((t) => t.color), ["#dc2626", "#f97316"]);
    assert.deepEqual(tagsOf(i, [customer, p0]).map((t) => t.color), ["#f97316", "#dc2626"]);
  });

  test("a Customer field and a customer label with the same tag and colour show once", () => {
    const label = { target: "Label", op: "is", value: "kind/customer-request", text: "Customer", color: "#f97316" };
    const both = issue({ fields: { Customer: { text: "Initech" } }, labels: ["kind/customer-request"] });
    assert.deepEqual(tagsOf(both, [customer, label]).map((t) => t.text), ["Customer · Initech"]);
    assert.deepEqual(tagsOf(issue({ labels: ["Kind/Customer-Request"] }), [customer, label]).map((t) => t.text), ["Customer"]);
    // The label rule first still keeps the customer's name.
    assert.deepEqual(tagsOf(both, [label, customer]), [{ text: "Customer · Initech", color: "#f97316", value: "Initech" }]);
  });

  test("Show value adds the card's value to an is rule, and can be turned off for has any value", () => {
    const named = { target: "Customer", op: "is", value: "Globex", text: "Key account", color: "#0ea5e9", showValue: true };
    assert.equal(tagsOf(issue({ fields: { Customer: { text: "globex" } } }), [named])[0].text, "Key account · globex");
    const quiet = { ...customer, showValue: false };
    assert.equal(tagsOf(issue({ fields: { Customer: { text: "Globex" } } }), [quiet])[0].text, "Customer");
  });

  test("Show value is on by default for has any value only, and never for labels", () => {
    const list = JSON.parse(JSON.stringify(context.parseRules([
      { target: "Customer", op: "any" },
      { target: "Customer", op: "is", value: "Globex" },
      { target: "Label", op: "is", value: "kind/bug", showValue: true },
    ])));
    assert.deepEqual(list.map((r) => r.showValue), [true, false, false]);
  });

  test("a value is only attached for the chip it stands for", () => {
    const not = { target: "Priority", op: "not", value: "P2", color: "#14b8a6" };
    assert.deepEqual(tagsOf(issue({ fields: { Priority: "P1" } }), [not]), [{ text: "Not P2", color: "#14b8a6" }]);
  });
});

describe("old Customer and P0 settings", () => {
  const legacy = (s) => JSON.parse(JSON.stringify(context.qgtLegacyRules(s)));

  test("a fresh install gets no rules", () => {
    assert.deepEqual(legacy({}), []);
  });

  test("saved settings become P0, Customer field and customer label rules, in the old order", () => {
    const rules = legacy({ customerOn: true, criticalOn: true, customerLabel: "kind/customer-request", customerColor: "#7c3aed" });
    assert.deepEqual(rules.map((r) => [r.target, r.op, r.value, r.text, r.color]), [
      ["Priority", "starts", "P0", "P0", "#dc2626"],
      ["Customer", "any", "", "Customer", "#7c3aed"],
      ["Label", "is", "kind/customer-request", "Customer", "#7c3aed"],
    ]);
  });

  test("a switched-off or emptied colour does not come back", () => {
    assert.deepEqual(legacy({ customerOn: false, criticalPriority: "" }), []);
  });
});

describe("your own highlights", () => {
  const rules = (list) => context.parseRules(list);
  const withRules = (list) => settings({ rules: rules(list) });
  const tagsOf = (i, list) => summarize(i, withRules(list)).tags;

  test("Label is a label, case-insensitively", () => {
    const list = [{ target: "label", op: "is", value: "kind/highlight", text: "Highlight", color: "#0ea5e9" }];
    assert.deepEqual(tagsOf(issue({ labels: ["Kind/Highlight"] }), list), [{ text: "Highlight", color: "#0ea5e9" }]);
    assert.deepEqual(tagsOf(issue({ labels: ["kind/bug"] }), list), []);
  });

  test("a field matches its whole value, case-insensitively", () => {
    const list = [{ target: "Decisions", op: "is", value: "Approved", color: "#eab308" }];
    assert.deepEqual(tagsOf(issue({ fields: { decisions: "approved" } }), list), [{ text: "Approved", color: "#eab308", value: "approved" }]);
    assert.deepEqual(tagsOf(issue({ fields: { Decisions: "Approved later" } }), list), []);
  });

  test("is not matches another value and an empty field", () => {
    const list = [{ target: "Priority", op: "not", value: "P2: Should Have", color: "#14b8a6" }];
    assert.equal(tagsOf(issue({ fields: { Priority: "P1: Must Have" } }), list).length, 1);
    assert.equal(tagsOf(issue({}), list).length, 1);
    assert.equal(tagsOf(issue({ fields: { Priority: "P2: Should Have" } }), list).length, 0);
  });

  test("is not on a label matches cards without it", () => {
    const list = [{ target: "Label", op: "not", value: "kind/internal" }];
    assert.equal(tagsOf(issue({ labels: ["kind/bug"] }), list).length, 1);
    assert.equal(tagsOf(issue({ labels: ["kind/internal"] }), list).length, 0);
  });

  test("every matching rule adds a tag, in the order of the settings", () => {
    const list = [
      { target: "Label", value: "kind/security", text: "Security" },
      { target: "Release", value: "2.2", text: "2.2" },
    ];
    const tags = tagsOf(issue({ labels: ["kind/security"], fields: { Release: "2.2" } }), list);
    assert.deepEqual(tags.map((x) => x.text), ["Security", "2.2"]);
  });

  test("an empty tag text falls back to the value, Not value, or the field name", () => {
    const list = JSON.parse(JSON.stringify(rules([{ target: "Release", value: "2.2" }, { target: "Release", op: "not", value: "2.1" }, { target: "Customer", op: "any" }])));
    assert.deepEqual(list.map((r) => r.text), ["2.2", "Not 2.1", "Customer"]);
  });

  test("unfinished rows are dropped, an unknown op means is, a bad colour gets the default", () => {
    const list = JSON.parse(JSON.stringify(rules([
      { target: "Priority", value: "  " },
      { target: "", value: "2.2" },
      { target: "Release", op: "maybe", value: "2.2", color: "red" },
    ])));
    assert.equal(list.length, 1);
    assert.equal(list[0].op, "is");
    assert.equal(list[0].color, "#0ea5e9");
  });

  test("anything that is not a list means no rules", () => {
    assert.equal(rules("kind/highlight").length, 0);
    assert.equal(rules(undefined).length, 0);
    assert.equal(rules([null, 3, "x"]).length, 0);
  });
});

describe("Who worked on it", () => {
  const did = (type, login, at) => ({ __typename: type, createdAt: at, [type === "IssueComment" ? "author" : "actor"]: { login } });
  const field = (name, login, at) => ({ createdAt: at, newValue: "x", actor: { login }, issueField: { name } });
  const opts = { field: "Stage", watch: ["samlee", "alexk"] };
  const who = (i) => JSON.parse(JSON.stringify(context.participants(i, opts))).map((p) => p.login);
  const withActivity = (events, nodes) => ({ ...issue({ events }), activity: { totalCount: nodes.length, nodes } });

  test("comments, changes to the field, assigning and closing count", () => {
    const i = withActivity([field("Stage", "samlee", "2026-12-01T10:00:00Z")], [did("ClosedEvent", "alexk", "2026-12-02T10:00:00Z")]);
    assert.deepEqual(who(i).sort(), ["alexk", "samlee"]);
  });

  test("a bulk change to another field (like Release) does not count", () => {
    const i = withActivity([field("Release", "samlee", "2026-12-07T10:00:00Z"), field("Stage", "alexk", "2026-12-03T10:00:00Z")], []);
    assert.deepEqual(who(i), ["alexk"]);
  });

  test("a mention from another issue does not count", () => {
    const i = withActivity([], [did("IssueComment", "samlee", "2026-12-01T10:00:00Z"), did("CrossReferencedEvent", "alexk", "2026-12-02T10:00:00Z")]);
    assert.deepEqual(who(i), ["samlee"]);
  });

  test("people who are not watched never show", () => {
    const i = withActivity([], [did("IssueComment", "someone", "2026-12-01T10:00:00Z")]);
    assert.deepEqual(who(i), []);
  });

  test("whoever did more comes first; a tie goes to whoever acted last", () => {
    const more = withActivity([field("Stage", "samlee", "2026-12-09T10:00:00Z")], [did("IssueComment", "alexk", "2026-12-01T10:00:00Z"), did("AssignedEvent", "alexk", "2026-12-02T10:00:00Z")]);
    assert.deepEqual(who(more), ["alexk", "samlee"]);
    const tie = withActivity([field("Stage", "samlee", "2026-12-09T10:00:00Z")], [did("IssueComment", "alexk", "2026-12-01T10:00:00Z")]);
    assert.deepEqual(who(tie), ["samlee", "alexk"]);
  });

  test("the query asks for comments, assignees and closing, only when people are watched", () => {
    const q = context.issueFields([], ["alexk"]);
    assert.match(q, /ISSUE_COMMENT, ASSIGNED_EVENT, UNASSIGNED_EVENT, CLOSED_EVENT, REOPENED_EVENT\]/);
    assert.doesNotMatch(q, /LABELED_EVENT|CROSS_REFERENCED_EVENT/);
    assert.doesNotMatch(context.issueFields([], []), /activity:/);
  });
});

describe("Points", () => {
  const did = (type, login, at) => ({ __typename: type, createdAt: at, [type === "IssueComment" ? "author" : "actor"]: { login } });
  const field = (name, login, at) => ({ createdAt: at, newValue: "Triage", actor: { login }, issueField: { name } });
  const W = { comments: 1, move: 1, assign: 1, close: 1, open: 0, labels: 0, fields: 0 };
  const score = (i, over = {}, now = Date.parse("2026-12-10T00:00:00Z")) =>
    JSON.parse(JSON.stringify(context.participants(i, { field: "Stage", watch: ["samlee", "alexk"], weights: W, ...over }, now))).map((p) => [p.login, p.points]);
  const withActivity = (events, nodes, extra = {}) => ({ ...issue({ events }), activity: { totalCount: nodes.length, nodes }, ...extra });

  test("one important action beats one normal action", () => {
    const i = withActivity([field("Stage", "samlee", "2026-12-05T00:00:00Z")], [did("IssueComment", "alexk", "2026-12-01T00:00:00Z")]);
    // Both normal: a tie, so whoever acted last (Sam) comes first.
    assert.deepEqual(score(i), [["samlee", 1], ["alexk", 1]]);
    // Comments important: Alex's one comment is worth 2 and comes first.
    assert.deepEqual(score(i, { weights: { ...W, comments: 2 } }), [["alexk", 2], ["samlee", 1]]);
  });

  test("ignored actions earn nothing, and nobody with 0 points shows", () => {
    const i = withActivity([field("Release", "samlee", "2026-12-07T00:00:00Z")], [did("LabeledEvent", "alexk", "2026-12-01T00:00:00Z")]);
    assert.deepEqual(score(i), []);
    assert.deepEqual(score(i, { weights: { ...W, fields: 1, labels: 2 } }), [["alexk", 2], ["samlee", 1]]);
  });

  test("opening the issue earns points when it is not ignored", () => {
    const i = withActivity([], [], { opener: { login: "alexk" }, openedAt: "2026-12-01T00:00:00Z" });
    assert.deepEqual(score(i), []);
    assert.deepEqual(score(i, { weights: { ...W, open: 2 } }), [["alexk", 2]]);
  });

  test("with recent counts more, the last 7 days count double", () => {
    const i = withActivity([], [did("IssueComment", "alexk", "2026-12-08T00:00:00Z"), did("IssueComment", "samlee", "2026-11-01T00:00:00Z")]);
    assert.deepEqual(score(i, { recent: true }), [["alexk", 2], ["samlee", 1]]);
  });

  test("each person says what they did, for the panel", () => {
    const i = withActivity([field("Stage", "alexk", "2026-12-02T00:00:00Z")], [did("IssueComment", "alexk", "2026-12-01T00:00:00Z"), did("IssueComment", "alexk", "2026-12-03T00:00:00Z")]);
    const [p] = JSON.parse(JSON.stringify(context.participants(i, { field: "Stage", watch: ["alexk"], weights: W })));
    assert.deepEqual([p.did, p.what], [{ comments: 2, move: 1 }, "commented"]);
  });

  test("a move GitHub logged blank names the current value, or none when it is not the latest", () => {
    const i = {
      ...issue({
        events: [
          event("Stage", null, "samlee", "2026-12-01T00:00:00Z", "added"),
          event("Stage", "Review", "alexk", "2026-12-02T00:00:00Z"),
          event("Stage", null, "alexk", "2026-12-03T00:00:00Z", "added"),
        ],
        fields: { Stage: "Done" },
      }),
    };
    const got = JSON.parse(JSON.stringify(context.participants(i, { field: "Stage", watch: ["samlee", "alexk"], weights: W }))).map((p) => [p.login, p.what]);
    assert.deepEqual(got, [["alexk", "moved it to Done"], ["samlee", "moved it"]]);
  });

  test("clearing the columns' field counts as a move and says so", () => {
    const i = issue({ events: [{ __typename: "IssueFieldRemovedEvent", createdAt: "2026-12-03T00:00:00Z", actor: { login: "alexk" }, issueField: { name: "Stage" } }] });
    const [p] = JSON.parse(JSON.stringify(context.participants(i, { field: "Stage", watch: ["alexk"], weights: W })));
    assert.deepEqual([p.did, p.what], [{ move: 1 }, "cleared Stage"]);
  });

  test("Who worked on it asks for the current value of the columns' issue field", () => {
    const q = (field) => context.issueFields([], ["alexk"], W, context.followedField({ track: "activity", columns: { field }, field: "QA Status" }));
    assert.match(q("Stage"), /issueFieldValues/);
    assert.doesNotMatch(q("Status"), /issueFieldValues/);
  });

  test("GitHub is asked only for what earns points", () => {
    const q = context.issueFields([], ["alexk"], { ...W, assign: 0, close: 0 });
    assert.match(q, /itemTypes: \[ISSUE_COMMENT\]/);
    assert.doesNotMatch(q, /opener/);
    assert.match(context.issueFields([], ["alexk"], { ...W, open: 1 }), /opener: author/);
    assert.match(context.issueFields([], ["alexk"], { ...W, labels: 2 }), /LABELED_EVENT, UNLABELED_EVENT/);
  });

  test("stored points other than 0, 1 or 2 fall back to the defaults", () => {
    assert.deepEqual(JSON.parse(JSON.stringify(context.parseWeights({ comments: 2, move: 7, labels: "x" }))), { ...W, comments: 2 });
  });
});

describe("Points: edges", () => {
  const did = (type, login, at) => ({ __typename: type, createdAt: at, [type === "IssueComment" ? "author" : "actor"]: { login } });
  const W = { comments: 1, move: 1, assign: 1, close: 1, open: 0, labels: 0, fields: 0 };
  const now = Date.parse("2026-12-10T00:00:00Z");
  const DAY = 24 * 60 * 60 * 1000;

  test("recent: exactly 7 days old counts once, just under 7 days counts double", () => {
    const at = (ms) => new Date(now - ms).toISOString();
    const i = { ...issue(), activity: { totalCount: 2, nodes: [did("IssueComment", "alexk", at(7 * DAY)), did("IssueComment", "samlee", at(7 * DAY - 1000))] } };
    const got = JSON.parse(JSON.stringify(context.participants(i, { field: "Stage", watch: ["samlee", "alexk"], weights: W, recent: true }, now))).map((p) => [p.login, p.points]);
    assert.deepEqual(got, [["samlee", 2], ["alexk", 1]]);
  });

  test("a long issue says only the newest activity was counted", () => {
    const i = { ...issue(), activity: { totalCount: 150, nodes: [did("IssueComment", "alexk", "2026-12-01T00:00:00Z")] } };
    const r = JSON.parse(JSON.stringify(context.summarize(i, { field: "Stage", rules: [], track: "activity", watch: ["alexk"], weights: W })));
    assert.equal(r.partial, true);
    const short = { ...issue(), activity: { totalCount: 1, nodes: [did("IssueComment", "alexk", "2026-12-01T00:00:00Z")] } };
    assert.equal(JSON.parse(JSON.stringify(context.summarize(short, { field: "Stage", rules: [], track: "activity", watch: ["alexk"], weights: W }))).partial, undefined);
  });
});

describe("Who set the status: only the latest run counts", () => {
  const set = (value, login, at, type = "User") => ({ createdAt: at, newValue: value, actor: { __typename: type, login }, issueField: { name: "QA Status" } });

  test("someone who set the value before it moved away is not credited when a bot sets it back", () => {
    const i = issue({ events: [set("In progress", "samlee", "2026-12-01T00:00:00Z"), set("Done", "alexk", "2026-12-02T00:00:00Z"), set("In progress", "release-bot", "2026-12-03T00:00:00Z", "Bot")] });
    assert.deepEqual(summarize(i), { status: "In progress", login: null, changedAt: "2026-12-03T00:00:00Z", tags: [] });
  });

  test("bots changing an issue field are skipped too", () => {
    const i = issue({ events: [set("In progress", "samlee", "2026-12-01T00:00:00Z"), set("In progress", "release-bot", "2026-12-02T00:00:00Z", "Bot")] });
    const r = summarize(i);
    assert.deepEqual([r.status, r.login, r.at], ["In progress", "samlee", "2026-12-01T00:00:00Z"]);
  });
});
