import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { event, fakeGitHub, issue, loadServiceWorker } from "./helpers/sandbox.mjs";

describe("project filter", () => {
  const { context } = loadServiceWorker();

  test("field names become the filter bar slug", () => {
    assert.equal(context.fieldSlug("QA Status"), "qa-status");
    assert.equal(context.fieldSlug("  Doc   Status "), "doc-status");
  });

  test("values are quoted and cannot break out of their quotes", () => {
    assert.equal(context.quote("In progress"), '"In progress"');
    assert.equal(context.quote('evil" OR x:"y'), '"evil OR x:y"');
  });

  test("the basket asks the project for the filter plus the statuses", async () => {
    const gh = fakeGitHub((q) => {
      if (q.includes("viewer")) return { viewer: { login: "me" } };
      return { organization: { projectV2: { url: "https://github.com/orgs/acme/projects/7", items: { pageInfo: { hasNextPage: false }, nodes: [] } } } };
    });
    const { send } = loadServiceWorker({ storage: { cardsOn: true, field: "QA Status", statuses: "In progress, Waiting for clarification", token: "t", project: "acme/7", basketFilter: "-repo:acme/docs" }, fetch: gh.fetch });
    await send({ type: "basket", force: true });
    const items = gh.calls.find((c) => c.query.includes("items(first: 100"));
    assert.equal(items.variables.q, '-repo:acme/docs qa-status:"In progress","Waiting for clarification"');
    assert.equal(items.variables.owner, "acme");
    assert.equal(items.variables.number, 7);
  });

  test("hidden repositories and the extra filter build the basket query", async () => {
    const gh = fakeGitHub((q) => {
      if (q.includes("viewer")) return { viewer: { login: "me" } };
      return { organization: { projectV2: { url: "u", items: { pageInfo: { hasNextPage: false }, nodes: [] } } } };
    });
    const { send } = loadServiceWorker({
      storage: { cardsOn: true, field: "QA Status", token: "t", project: "acme/7", hiddenRepos: "acme/docs, acme/site", basketExtra: "label:bug", statuses: "Ready" },
      fetch: gh.fetch,
    });
    await send({ type: "basket", force: true });
    const items = gh.calls.find((c) => c.query.includes("items(first: 100"));
    assert.equal(items.variables.q, '-repo:acme/docs,acme/site label:bug qa-status:"Ready"');
  });

  test("no hidden repositories and no extra filter leaves only the statuses", async () => {
    const gh = fakeGitHub((q) => {
      if (q.includes("viewer")) return { viewer: { login: "me" } };
      return { organization: { projectV2: { url: "u", items: { pageInfo: { hasNextPage: false }, nodes: [] } } } };
    });
    const { send } = loadServiceWorker({ storage: { cardsOn: true, field: "QA Status", token: "t", project: "acme/7", hiddenRepos: "", statuses: "Ready" }, fetch: gh.fetch });
    await send({ type: "basket", force: true });
    assert.equal(gh.calls.find((c) => c.query.includes("items(first: 100")).variables.q, 'qa-status:"Ready"');
  });
});

describe("issue queries", () => {
  const { context } = loadServiceWorker();

  test("page values travel as variables, never inside the query text", () => {
    const { query, variables } = context.batchQuery(["acme/web#12", "acme/api#3"]);
    assert.equal(variables.o0, "acme");
    assert.equal(variables.r1, "api");
    assert.equal(variables.n0, 12);
    assert.ok(!query.includes("acme"));
    assert.ok(query.includes("repository(owner: $o0, name: $r0)"));
  });

  test("lookups ignore keys that are not owner/repo#number", async () => {
    const gh = fakeGitHub(() => ({}));
    const { send } = loadServiceWorker({ storage: { token: "t" }, fetch: gh.fetch });
    const res = await send({ type: "lookup", keys: ["not a key", "acme/web"] });
    assert.deepEqual(JSON.parse(JSON.stringify(res.result)), {});
    assert.equal(gh.calls.length, 0);
  });

  test("issues are asked for in batches of 10", async () => {
    const gh = fakeGitHub((q, v) => {
      const out = {};
      for (const k of Object.keys(v).filter((x) => x.startsWith("n"))) {
        out[`i${k.slice(1)}`] = { issue: issue({ events: [event("QA Status", "Done", "a", "2026-12-01T00:00:00Z")] }) };
      }
      return out;
    });
    const { send } = loadServiceWorker({ storage: { token: "t" }, fetch: gh.fetch });
    const keys = Array.from({ length: 23 }, (_, i) => `acme/web#${i + 1}`);
    const res = await send({ type: "lookup", keys });
    assert.equal(Object.keys(res.result).length, 23);
    assert.deepEqual(gh.calls.map((c) => Object.keys(c.variables).length / 3).sort((a, b) => a - b), [3, 10, 10]);
  });

  test("an issue GitHub returns empty inside a batch is asked again on its own", async () => {
    let round = 0;
    const gh = fakeGitHub((q, v) => {
      round += 1;
      const n = Object.keys(v).filter((x) => x.startsWith("n")).length;
      const out = {};
      for (let i = 0; i < n; i += 1) {
        const silentGap = round === 1 && v[`n${i}`] === 2;
        out[`i${i}`] = { issue: issue({ events: silentGap ? [] : [event("QA Status", "In progress", "bob", "2026-12-01T00:00:00Z")] }) };
      }
      return out;
    });
    const { send } = loadServiceWorker({ storage: { cardsOn: true, field: "QA Status", statuses: "In progress, Waiting for clarification", token: "t" }, fetch: gh.fetch });
    const res = await send({ type: "lookup", keys: ["acme/web#1", "acme/web#2", "acme/web#3"] });
    assert.equal(res.result["acme/web#2"].status, "In progress");
    assert.equal(gh.calls.length, 2);
    assert.deepEqual(gh.calls[1].variables, { o0: "acme", r0: "web", n0: 2 });
  });

  test("a second lookup within two minutes is served from the cache", async () => {
    const gh = fakeGitHub(() => ({ i0: { issue: issue({ events: [event("QA Status", "Done", "a", "2026-12-01T00:00:00Z")] }) } }));
    const { send } = loadServiceWorker({ storage: { token: "t" }, fetch: gh.fetch });
    await send({ type: "lookup", keys: ["acme/web#1"] });
    await send({ type: "lookup", keys: ["acme/web#1"] });
    assert.equal(gh.calls.length, 1);
  });

  test("no token answers no-token without calling GitHub", async () => {
    const gh = fakeGitHub(() => ({}));
    const { send } = loadServiceWorker({ storage: {}, fetch: gh.fetch });
    assert.equal((await send({ type: "lookup", keys: ["acme/web#1"] })).error, "no-token");
    assert.equal(gh.calls.length, 0);
  });
});

describe("basket: a card answered before GitHub logged the move", () => {
  test("is asked again when the board says it is in your status but the cached answer does not", async () => {
    let logged = false;
    const gh = fakeGitHub((q) => {
      if (q.includes("viewer")) return { viewer: { login: "me" } };
      if (q.includes("items(first: 100")) return { organization: { projectV2: { url: "https://p", items: { pageInfo: { hasNextPage: false }, nodes: [{ content: { number: 1, title: "Moved", url: "u1", state: "OPEN", repository: { nameWithOwner: "acme/web" } } }] } } } };
      const events = logged ? [event("QA Status", "In progress", "me", "2026-12-01T00:00:00Z")] : [event("Stage", "Done", "bot", "2026-11-01T00:00:00Z")];
      return { i0: { issue: issue({ events }) } };
    });
    let t = Date.now();
    const { send } = loadServiceWorker({ storage: { cardsOn: true, field: "QA Status", statuses: "In progress", token: "t", project: "acme/7" }, fetch: gh.fetch, now: () => t });
    await send({ type: "lookup", keys: ["acme/web#1"] });
    logged = true;
    t += 30_000;
    const res = JSON.parse(JSON.stringify(await send({ type: "basket", force: true })));
    assert.deepEqual(res.groups[0].items.map((i) => i.number), [1]);
  });
});

describe("basket: cards on the board's own Status with nothing logged", () => {
  test("are not asked again on every build", async () => {
    const gh = fakeGitHub((q) => {
      if (q.includes("viewer")) return { viewer: { login: "me" } };
      if (q.includes("items(first: 100")) return { organization: { projectV2: { url: "https://p", items: { pageInfo: { hasNextPage: false }, nodes: [{ content: { number: 1, title: "Old", url: "u1", state: "OPEN", repository: { nameWithOwner: "acme/web" } } }] } } } };
      return { i0: { issue: issue({ events: [event("Stage", "Done", "bot", "2026-11-01T00:00:00Z")] }) } };
    });
    const { send } = loadServiceWorker({ storage: { cardsOn: true, field: "Status", statuses: "In progress", token: "t", project: "acme/7" }, fetch: gh.fetch });
    await send({ type: "basket", force: true });
    const before = gh.calls.filter((c) => c.variables.n0).length;
    await send({ type: "basket", force: true });
    assert.equal(gh.calls.filter((c) => c.variables.n0).length, before);
  });
});

describe("basket: an answer the board got seconds ago", () => {
  test("is not asked again", async () => {
    const gh = fakeGitHub((q) => {
      if (q.includes("viewer")) return { viewer: { login: "me" } };
      if (q.includes("items(first: 100")) return { organization: { projectV2: { url: "https://p", items: { pageInfo: { hasNextPage: false }, nodes: [{ content: { number: 1, title: "Moved", url: "u1", state: "OPEN", repository: { nameWithOwner: "acme/web" } } }] } } } };
      return { i0: { issue: { ...issue({ events: [event("QA Status", "Todo", "me", "2026-11-01T00:00:00Z")], fields: { "QA Status": "In progress" } }), updatedAt: new Date().toISOString() } } };
    });
    const { send } = loadServiceWorker({ storage: { cardsOn: true, field: "QA Status", statuses: "In progress", token: "t", project: "acme/7" }, fetch: gh.fetch });
    assert.equal((await send({ type: "lookup", keys: ["acme/web#1"] })).result["acme/web#1"].pending, true);
    await send({ type: "basket", force: true });
    assert.equal(gh.calls.filter((c) => c.variables.n0).length, 1);
  });
});

describe("basket: an answer that still disagrees after being asked again", () => {
  test("is not asked again on every build", async () => {
    const gh = fakeGitHub((q) => {
      if (q.includes("viewer")) return { viewer: { login: "me" } };
      if (q.includes("items(first: 100")) return { organization: { projectV2: { url: "https://p", items: { pageInfo: { hasNextPage: false }, nodes: [{ content: { number: 1, title: "Renamed", url: "u1", state: "OPEN", repository: { nameWithOwner: "acme/web" } } }] } } } };
      return { i0: { issue: issue({ events: [event("QA Status", "QA", "me", "2026-11-01T00:00:00Z")] }) } };
    });
    let t = Date.now();
    const { send } = loadServiceWorker({ storage: { cardsOn: true, field: "QA Status", statuses: "In QA", token: "t", project: "acme/7" }, fetch: gh.fetch, now: () => t });
    await send({ type: "lookup", keys: ["acme/web#1"] });
    const cards = () => gh.calls.filter((c) => c.variables.n0).length;
    t += 30_000;
    await send({ type: "basket", force: true });
    const afterFirst = cards();
    t += 30_000;
    await send({ type: "basket", force: true });
    // An open board asks the card again; My cards still does not.
    t += 150_000;
    await send({ type: "lookup", keys: ["acme/web#1"] });
    t += 30_000;
    await send({ type: "basket", force: true });
    assert.equal(afterFirst, 2);
    assert.equal(cards(), 3);
  });
});

describe("basket", () => {
  const items = [
    { number: 1, title: "Old one", url: "u1", state: "OPEN", repository: { nameWithOwner: "acme/web" } },
    { number: 2, title: "Someone else's", url: "u2", state: "OPEN", repository: { nameWithOwner: "acme/web" } },
    { number: 3, title: "Newer one", url: "u3", state: "CLOSED", repository: { nameWithOwner: "acme/api" } },
    { number: 4, title: "Waiting", url: "u4", state: "OPEN", repository: { nameWithOwner: "acme/api" } },
  ];
  const changes = {
    "web#1": ["In progress", "me", "2026-11-01T00:00:00Z"],
    "web#2": ["In progress", "other", "2026-11-02T00:00:00Z"],
    "api#3": ["In progress", "Me", "2026-12-01T00:00:00Z"],
    "api#4": ["Waiting for clarification", "me", "2026-11-15T00:00:00Z"],
  };
  const gh = () => fakeGitHub((q, v) => {
    if (q.includes("viewer")) return { viewer: { login: "me" } };
    if (q.includes("items(first: 100")) {
      return { organization: { projectV2: { url: "https://p", items: { pageInfo: { hasNextPage: false }, nodes: items.map((content) => ({ content })) } } } };
    }
    const out = {};
    for (const k of Object.keys(v).filter((x) => x.startsWith("n"))) {
      const i = k.slice(1);
      const [status, login, at] = changes[`${v[`r${i}`]}#${v[k]}`];
      out[`i${i}`] = { issue: issue({ events: [event("QA Status", status, login, at)], fields: v[k] === 1 ? { Customer: { text: "Globex" } } : {} }) };
    }
    return out;
  });

  test("keeps only cards set by the signed-in user, grouped by status, longest held first", async () => {
    const { send, browser } = loadServiceWorker({ storage: { cardsOn: true, field: "QA Status", statuses: "In progress, Waiting for clarification", token: "t", project: "acme/7", highlights: [{ target: "Customer", op: "any", text: "Customer", color: "#f97316" }] }, fetch: gh().fetch });
    const res = JSON.parse(JSON.stringify(await send({ type: "basket", force: true })));
    assert.equal(res.login, "me");
    assert.deepEqual(res.groups.map((g) => g.status), ["In progress", "Waiting for clarification"]);
    assert.deepEqual(res.groups[0].items.map((i) => i.number), [1, 3]);
    assert.deepEqual(res.groups[1].items.map((i) => i.number), [4]);
    assert.deepEqual(res.groups[0].items[0].tags, [{ text: "Customer · Globex", color: "#f97316", value: "Globex" }]);
    assert.equal(browser.badge.text, "2");
  });
});

describe("first use", () => {
  test("without a board My cards asks for one and does not call GitHub", async () => {
    const gh = fakeGitHub(() => ({ viewer: { login: "me" } }));
    const { send, browser } = loadServiceWorker({ storage: { token: "t", cardsOn: true }, fetch: gh.fetch });
    assert.equal((await send({ type: "basket", force: true })).error, "no-board");
    assert.equal(gh.calls.length, 0);
    assert.equal(browser.badge.text, "");
  });
});

describe("messages", () => {
  test("messages from another extension are ignored", async () => {
    const gh = fakeGitHub(() => ({}));
    const { send } = loadServiceWorker({ storage: { token: "t" }, fetch: gh.fetch });
    const res = await send({ type: "lookup", keys: ["acme/web#1"] }, { id: "someone-else" });
    assert.deepEqual(res, { ignored: true });
    assert.equal(gh.calls.length, 0);
  });

  test("the token goes only to the GitHub GraphQL endpoint", async () => {
    const gh = fakeGitHub(() => ({ viewer: { login: "me" } }));
    const { send } = loadServiceWorker({ storage: {}, fetch: gh.fetch });
    await send({ type: "testToken", token: " secret " });
    assert.equal(gh.calls[0].url, "https://api.github.com/graphql");
    assert.equal(gh.calls[0].headers.Authorization, "bearer secret");
  });
});

describe("suggestions for the settings", () => {
  test("collects labels, fields with values, repositories and assignees from the board", async () => {
    const node = (repo, labels, fields, logins) => ({
      content: {
        number: 1,
        repository: { nameWithOwner: repo },
        labels: { nodes: labels.map((name) => ({ name })) },
        assignees: { nodes: logins.map((login) => ({ login, name: login === "sam" ? "Sam Lee" : null })) },
        issueFieldValues: { nodes: fields },
      },
    });
    const gh = fakeGitHub(() => ({
      organization: { projectV2: { url: "u", items: { pageInfo: { hasNextPage: false }, nodes: [
        node("acme-labs/api", ["kind/bug", "Kind/Bug"], [{ name: "P1: Must Have", field: { name: "Priority" } }, { name: "2.10", field: { name: "Version" } }], ["sam"]),
        node("acme-labs/web", ["kind/highlight"], [{ name: "2.2", field: { name: "Version" } }, { value: "Globex", field: { name: "Customer" } }], ["alex", "Sam"]),
      ] } } },
    }));
    const { send } = loadServiceWorker({ storage: { token: "t", project: "acme-labs/7" }, fetch: gh.fetch });
    const res = JSON.parse(JSON.stringify(await send({ type: "suggestions" })));
    assert.deepEqual(res.labels, ["kind/bug", "kind/highlight"]);
    assert.deepEqual(res.fields, { Priority: ["P1: Must Have"], Version: ["2.2", "2.10"], Customer: ["Globex"] });
    assert.deepEqual(res.fieldTypes, { Priority: "select", Version: "select", Customer: "text" });
    assert.deepEqual(res.repos, ["acme-labs/api", "acme-labs/web"]);
    assert.deepEqual(res.logins, ["alex", "sam"]);
    assert.deepEqual(res.people, [{ login: "alex", name: "" }, { login: "sam", name: "Sam" }]);
  });

  test("without a board there is nothing to suggest and no GitHub call", async () => {
    const gh = fakeGitHub(() => ({}));
    const { send } = loadServiceWorker({ storage: { token: "t", project: "/" }, fetch: gh.fetch });
    const res = JSON.parse(JSON.stringify(await send({ type: "suggestions" })));
    assert.deepEqual(res.labels, []);
    assert.equal(gh.calls.length, 0);
  });
});

describe("fewer GitHub calls", () => {
  test("with badges and card colours off the board asks GitHub nothing", async () => {
    const gh = fakeGitHub(() => ({}));
    const { send } = loadServiceWorker({ storage: { token: "t", badgesOn: false, coloursOn: false }, fetch: gh.fetch });
    const res = await send({ type: "lookup", keys: ["acme-labs/api#1"] });
    assert.equal(gh.calls.length, 0);
    assert.equal(res.features.copy, true);
  });

  const board = (nodes = []) => ({ organization: { projectV2: { url: "u", field: null, items: { pageInfo: { hasNextPage: false }, nodes } } } });

  test("card lookups ask for labels and fields only when a rule reads them", async () => {
    const queryFor = async (highlights) => {
      const gh = fakeGitHub(() => ({ i0: { issue: issue({ events: [event("Status", "Todo", "sam", "2026-12-01T00:00:00Z")] }) } }));
      const { send } = loadServiceWorker({ storage: { token: "t", highlights }, fetch: gh.fetch });
      await send({ type: "lookup", keys: ["acme-labs/api#1"] });
      return gh.calls[0].query;
    };
    const none = await queryFor([]);
    assert.ok(!none.includes("labels(") && !none.includes("issueFieldValues"));
    const label = await queryFor([{ target: "Label", value: "bug" }]);
    assert.ok(label.includes("labels(") && !label.includes("issueFieldValues"));
    const field = await queryFor([{ target: "Priority", value: "P1" }]);
    assert.ok(!field.includes("labels(") && field.includes("issueFieldValues"));
  });

  test("the settings dropdowns read the board once and reuse it", async () => {
    const gh = fakeGitHub(() => board([{ content: { number: 1, repository: { nameWithOwner: "acme-labs/api" }, labels: { nodes: [{ name: "bug" }] } } }]));
    const { send } = loadServiceWorker({ storage: { token: "t", project: "acme-labs/7" }, fetch: gh.fetch });
    await send({ type: "suggestions" });
    const after = gh.calls.length;
    await send({ type: "suggestions" });
    assert.equal(gh.calls.length, after);
  });

  test("My cards asked for twice at once makes one set of requests", async () => {
    const gh = fakeGitHub((q) => (q.includes("viewer") ? { viewer: { login: "me" } } : board()));
    const { send } = loadServiceWorker({ storage: { token: "t", project: "acme-labs/7", cardsOn: true }, fetch: gh.fetch });
    await Promise.all([send({ type: "basket", force: true }), send({ type: "basket", force: true })]);
    assert.equal(gh.calls.filter((c) => c.query.includes("items(first: 100")).length, 1);
  });
});

describe("My cards switch", () => {
  test("off: no GitHub calls, no number, and the icon opens the settings", async () => {
    const gh = fakeGitHub(() => ({ viewer: { login: "me" } }));
    const { send, browser, context } = loadServiceWorker({ storage: { token: "t", project: "acme-labs/7", cardsOn: false }, fetch: gh.fetch });
    assert.equal((await send({ type: "basket", force: true })).error, "off");
    await context.applyCardsSwitch();
    assert.equal(gh.calls.length, 0);
    assert.equal(browser.badge.text, "");
    assert.equal(browser.badge.popup, "");
  });

  test("off by default: a fresh install's icon opens the settings, with no timer", async () => {
    const { browser, context } = loadServiceWorker({ storage: {} });
    await context.applyCardsSwitch();
    assert.equal(browser.badge.popup, "");
    assert.equal(browser.api.alarms.created, 0);
  });

  test("on: the icon opens the popup", async () => {
    const { browser, context } = loadServiceWorker({ storage: { cardsOn: true } });
    await context.applyCardsSwitch();
    assert.equal(browser.badge.popup, "src/popup/popup.html");
  });

  test("the refresh timer is created once, not again on every worker start", async () => {
    const { browser, context } = loadServiceWorker({ storage: { cardsOn: true } });
    await context.applyCardsSwitch();
    await context.applyCardsSwitch();
    assert.equal(browser.api.alarms.created, 1);
  });
});

describe("drawing at once after a reload", () => {
  const answer = () => fakeGitHub(() => ({ i0: { issue: issue({ events: [event("Status", "In progress", "sam", "2026-12-01T00:00:00Z")] }) } }));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  test("known answers come back without asking GitHub", async () => {
    const gh = answer();
    const { send } = loadServiceWorker({ storage: { token: "t" }, fetch: gh.fetch });
    await send({ type: "lookup", keys: ["acme-labs/api#1"] });
    const calls = gh.calls.length;
    const cached = JSON.parse(JSON.stringify(await send({ type: "lookupCached", keys: ["acme-labs/api#1", "acme-labs/api#2"] })));
    assert.equal(gh.calls.length, calls);
    assert.deepEqual(Object.keys(cached.result), ["acme-labs/api#1"]);
    assert.equal(cached.result["acme-labs/api#1"].login, "sam");
  });

  test("answers survive the worker being stopped, within the same browser session", async () => {
    const session = {};
    const first = loadServiceWorker({ storage: { token: "t" }, session, fetch: answer().fetch });
    await first.send({ type: "lookup", keys: ["acme-labs/api#1"] });
    await wait(600); // the copy is written half a second after the answer
    const gh = answer();
    const second = loadServiceWorker({ storage: { token: "t" }, session, fetch: gh.fetch });
    const cached = JSON.parse(JSON.stringify(await second.send({ type: "lookupCached", keys: ["acme-labs/api#1"] })));
    assert.equal(cached.result["acme-labs/api#1"].login, "sam");
    assert.equal(gh.calls.length, 0);
  });

  test("a settings change forgets the saved answers", async () => {
    const session = {};
    const { send, browser } = loadServiceWorker({ storage: { token: "t" }, session, fetch: answer().fetch });
    await send({ type: "lookup", keys: ["acme-labs/api#1"] });
    await wait(600);
    browser.api.storage.onChanged.fns[0]({ field: { newValue: "QA Status" } }, "local");
    assert.equal(session.cards, undefined);
    assert.deepEqual(JSON.parse(JSON.stringify(await send({ type: "lookupCached", keys: ["acme-labs/api#1"] }))).result, {});
  });

  test("without a token nothing is drawn from memory", async () => {
    const { send } = loadServiceWorker({ storage: {} });
    assert.deepEqual(JSON.parse(JSON.stringify(await send({ type: "lookupCached", keys: ["acme-labs/api#1"] }))).result, {});
  });
});

describe("Who worked on it follows the columns of the board view", () => {
  const view = { owner: "acme-labs", number: 7, view: 3 };
  const fieldEvent = (name, value, login, at) => ({ createdAt: at, newValue: value, actor: { login }, issueField: { name } });
  const gh = () => fakeGitHub((q) => {
    if (q.includes("verticalGroupByFields")) return { organization: { projectV2: { view: { verticalGroupByFields: { nodes: [{ name: "Stage" }] }, groupByFields: { nodes: [] } } } } };
    return {
      i0: {
        issue: {
          ...issue({ events: [fieldEvent("Stage", "Triage", "alexk", "2026-12-03T10:00:00Z"), fieldEvent("Release", "2.1", "samlee", "2026-12-07T10:00:00Z")] }),
          activity: { totalCount: 0, nodes: [] },
        },
      },
    };
  });
  const storage = { token: "t", project: "acme-labs/7", track: "activity", watch: "alexk, samlee" };

  test("moving the card between the view's columns counts, other fields do not", async () => {
    const g = gh();
    const { send } = loadServiceWorker({ storage, fetch: g.fetch });
    const res = await send({ type: "lookup", keys: ["acme-labs/web#1"], view });
    assert.deepEqual(JSON.parse(JSON.stringify(res.result["acme-labs/web#1"].people.map((p) => [p.login, p.what]))), [["alexk", "moved it to Triage"]]);
    const asked = g.calls.find((c) => c.query.includes("verticalGroupByFields"));
    assert.deepEqual(asked.variables, { owner: "acme-labs", number: 7, view: 3 });
  });

  test("the view is asked once, then remembered", async () => {
    const g = gh();
    const { send } = loadServiceWorker({ storage, fetch: g.fetch });
    await send({ type: "lookup", keys: ["acme-labs/web#1"], view });
    await send({ type: "lookup", keys: ["acme-labs/web#2"], view });
    assert.equal(g.calls.filter((c) => c.query.includes("verticalGroupByFields")).length, 1);
  });

  test("Who set the status never asks for the view unless the board asks", async () => {
    const g = gh();
    const { send } = loadServiceWorker({ storage: { ...storage, track: "field" }, fetch: g.fetch });
    const plainAnswer = await send({ type: "lookup", keys: ["acme-labs/web#1"], view });
    assert.equal(g.calls.filter((c) => c.query.includes("verticalGroupByFields")).length, 0);
    assert.equal(plainAnswer.columns, undefined);
    const asked = await send({ type: "lookup", keys: ["acme-labs/web#1"], view, columns: true });
    await send({ type: "lookup", keys: ["acme-labs/web#1"], view, columns: true });
    assert.equal(g.calls.filter((c) => c.query.includes("verticalGroupByFields")).length, 1);
    assert.deepEqual([asked.columns, asked.field], ["Stage", "Status"]);
  });

  test("a view from the page is checked before use", () => {
    const { context } = loadServiceWorker();
    assert.equal(context.pageView({ owner: "acme labs", number: 7, view: 3 }), null);
    assert.equal(context.pageView({ owner: "acme", number: "x", view: 3 }), null);
    assert.equal(context.pageView(null), null);
    assert.deepEqual(JSON.parse(JSON.stringify(context.pageView({ owner: "acme", number: "7", view: 3 }))), { owner: "acme", number: 7, view: 3 });
  });
});

describe("Who worked on it: columns and retries", () => {
  const view = { owner: "acme-labs", number: 7, view: 3 };
  const storage = { token: "t", project: "acme-labs/7", track: "activity", watch: "alexk", activityWeights: { comments: 1, move: 1, assign: 1, close: 1, open: 1, labels: 0, fields: 0 } };

  test("a failed view lookup is not kept: the next lookup asks again", async () => {
    let viewCalls = 0;
    const fetch = async (url, init) => {
      const { query } = JSON.parse(init.body);
      if (query.includes("verticalGroupByFields")) {
        viewCalls += 1;
        return { ok: false, status: 500, json: async () => ({}) };
      }
      return { ok: true, status: 200, json: async () => ({ data: { i0: { issue: { ...issue(), activity: { totalCount: 0, nodes: [] } } } } }) };
    };
    const { send } = loadServiceWorker({ storage, fetch });
    await send({ type: "lookup", keys: ["acme-labs/web#1"], view });
    await send({ type: "lookup", keys: ["acme-labs/web#1"], view });
    assert.equal(viewCalls, 2);
  });

  test("My cards does not borrow the columns of a view from another project", async () => {
    const { context } = loadServiceWorker({ storage, session: { lastColumns: { owner: "globex", number: 2, view: 1, field: "Stage" } } });
    const cols = JSON.parse(JSON.stringify(await context.columnsOf(await context.getSettings(), null)));
    assert.deepEqual(cols, { owner: "acme-labs", number: 7, field: "Status" });
  });

  test("after a restart, the board still draws at once from the last view's columns", async () => {
    const card = { ts: Date.now(), people: [{ login: "alexk", points: 1 }], tags: [] };
    const gh = fakeGitHub(() => ({}));
    const { send } = loadServiceWorker({ storage, fetch: gh.fetch, session: { lastColumns: { ...view, field: "Stage" }, cards: { "acme-labs/web#1|acme-labs/7:stage|alexk": card } } });
    const res = await send({ type: "lookupCached", keys: ["acme-labs/web#1"], view });
    assert.equal(res.result["acme-labs/web#1"].people[0].login, "alexk");
    assert.equal(gh.calls.length, 0);
  });

  test("an issue that comes back with only its author is asked again on its own", async () => {
    const gh = fakeGitHub((q, v) => {
      if (q.includes("verticalGroupByFields")) return { organization: { projectV2: { view: { verticalGroupByFields: { nodes: [{ name: "Stage" }] }, groupByFields: { nodes: [] } } } } };
      const n = Object.keys(v).filter((x) => x.startsWith("n")).length;
      const out = {};
      for (let i = 0; i < n; i += 1) out[`i${i}`] = { issue: { ...issue(), opener: { login: "alexk" }, openedAt: "2026-12-01T00:00:00Z", activity: { totalCount: 0, nodes: [] } } };
      return out;
    });
    const { send } = loadServiceWorker({ storage, fetch: gh.fetch });
    await send({ type: "lookup", keys: ["acme-labs/web#1", "acme-labs/web#2"], view });
    const issueCalls = gh.calls.filter((c) => c.query.includes("issue(number"));
    assert.equal(issueCalls.length, 3); // one batch, then each issue again on its own
  });
});

describe("Who worked on it: caching, switches and My cards", () => {
  const view = { owner: "acme-labs", number: 7, view: 3 };
  const grouped = (name) => ({ organization: { projectV2: { view: { verticalGroupByFields: { nodes: [{ name }] }, groupByFields: { nodes: [] } } } } });
  const moved = (name, value, login, at) => ({ createdAt: at, newValue: value, actor: { login }, issueField: { name } });
  const issues = (v, make) => Object.fromEntries(Object.keys(v).filter((x) => x.startsWith("n")).map((k) => [`i${k.slice(1)}`, { issue: make(v[k]) }]));
  const storage = { token: "t", project: "acme-labs/7", track: "activity", watch: "alexk, samlee" };

  test("answers for one view's columns are never shown on a view with other columns", async () => {
    const gh = fakeGitHub((q, v) => {
      if (q.includes("verticalGroupByFields")) return grouped(v.view === 3 ? "Stage" : "Status");
      return issues(v, () => ({ ...issue({ events: [moved("Stage", "Triage", "alexk", "2026-12-01T00:00:00Z")] }), activity: { totalCount: 0, nodes: [] } }));
    });
    const { send } = loadServiceWorker({ storage, fetch: gh.fetch });
    const onStage = await send({ type: "lookup", keys: ["acme-labs/web#1"], view });
    const onStatus = await send({ type: "lookup", keys: ["acme-labs/web#1"], view: { ...view, view: 4 } });
    assert.equal(onStage.result["acme-labs/web#1"].people.length, 1);
    assert.equal(onStatus.result["acme-labs/web#1"].people.length, 0); // Stage moves do not count on a Status view
    assert.equal(gh.calls.filter((c) => c.query.includes("issue(number")).length >= 2, true);
  });

  test("with the Who's on it switch off, no activity and no view are asked for", async () => {
    const gh = fakeGitHub((q, v) => issues(v, () => issue({ events: [moved("Stage", "Triage", "alexk", "2026-12-01T00:00:00Z")] })));
    const { send } = loadServiceWorker({ storage: { ...storage, badgesOn: false, highlights: [{ target: "Label", op: "is", value: "bug", text: "Bug", color: "#dc2626" }] }, fetch: gh.fetch });
    await send({ type: "lookup", keys: ["acme-labs/web#1"], view });
    assert.equal(gh.calls.some((c) => c.query.includes("verticalGroupByFields") || c.query.includes("activity:")), false);
  });

  test("a failed view lookup shows the error and caches nothing", async () => {
    let fail = true;
    const fetch = async (url, init) => {
      const { query, variables } = JSON.parse(init.body);
      if (query.includes("verticalGroupByFields")) return fail ? { ok: false, status: 502, json: async () => ({}) } : { ok: true, status: 200, json: async () => ({ data: grouped("Stage") }) };
      return { ok: true, status: 200, json: async () => ({ data: issues(variables, () => ({ ...issue({ events: [moved("Stage", "Triage", "alexk", "2026-12-01T00:00:00Z")] }), activity: { totalCount: 0, nodes: [] } })) }) };
    };
    const { send } = loadServiceWorker({ storage, fetch });
    const bad = await send({ type: "lookup", keys: ["acme-labs/web#1"], view });
    assert.match(bad.error, /502/);
    fail = false;
    const good = await send({ type: "lookup", keys: ["acme-labs/web#1"], view });
    assert.equal(good.error, undefined);
    assert.equal(good.result["acme-labs/web#1"].people[0].login, "alexk");
  });

  test("settings saved while a lookup waits for the view are not cached with the old answer", async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const gh = fakeGitHub(async (q, v) => {
      if (q.includes("verticalGroupByFields")) { await gate; return grouped("Stage"); }
      return issues(v, () => ({ ...issue({ events: [moved("Stage", "Triage", "alexk", "2026-12-01T00:00:00Z")] }), activity: { totalCount: 0, nodes: [] } }));
    });
    const { send, browser } = loadServiceWorker({ storage, fetch: gh.fetch });
    const pending = send({ type: "lookup", keys: ["acme-labs/web#1"], view });
    await new Promise((r) => setTimeout(r, 0));
    browser.api.storage.onChanged.fns[0]({ watch: { newValue: "samlee" } }, "local"); // a save
    release();
    await pending;
    const before = gh.calls.filter((c) => c.query.includes("issue(number")).length;
    await send({ type: "lookup", keys: ["acme-labs/web#1"], view });
    assert.equal(gh.calls.filter((c) => c.query.includes("issue(number")).length, before + 1); // asked again, not served stale
  });

  test("an activity list that says it has items but came back empty is asked again", async () => {
    let round = 0;
    const gh = fakeGitHub((q, v) => {
      if (q.includes("verticalGroupByFields")) return grouped("Stage");
      round += 1;
      return issues(v, () => ({ ...issue({ events: [moved("Stage", "Triage", "samlee", "2026-12-01T00:00:00Z")] }), activity: round === 1 ? { totalCount: 2, nodes: [] } : { totalCount: 1, nodes: [{ __typename: "IssueComment", createdAt: "2026-12-02T00:00:00Z", author: { login: "alexk" } }] } }));
    });
    const { send } = loadServiceWorker({ storage, fetch: gh.fetch });
    const res = await send({ type: "lookup", keys: ["acme-labs/web#1"], view });
    assert.deepEqual(JSON.parse(JSON.stringify(res.result["acme-labs/web#1"].people.map((p) => p.login))).sort(), ["alexk", "samlee"]);
  });

  test("My cards counts the user even when not watched, reads only open cards, and names the others", async () => {
    const items = [
      { number: 1, title: "Mine", url: "u1", state: "OPEN", repository: { nameWithOwner: "acme-labs/web" } },
      { number: 2, title: "Not mine", url: "u2", state: "OPEN", repository: { nameWithOwner: "acme-labs/web" } },
    ];
    const gh = fakeGitHub((q, v) => {
      if (q.includes("viewer")) return { viewer: { login: "Kim" } };
      if (q.includes("items(first: 100")) return { organization: { projectV2: { url: "https://p", items: { pageInfo: { hasNextPage: false }, nodes: items.map((content) => ({ content })) } } } };
      return issues(v, (n) => ({
        ...issue({ events: [moved("Status", "Doing", n === 1 ? "kim" : "alexk", "2026-12-01T00:00:00Z")] }),
        activity: { totalCount: 1, nodes: [{ __typename: "IssueComment", createdAt: "2026-12-02T00:00:00Z", author: { login: "alexk" } }] },
      }));
    });
    const { send, browser } = loadServiceWorker({ storage: { ...storage, watch: "alexk", cardsOn: true, field: "Status" }, fetch: gh.fetch });
    const res = JSON.parse(JSON.stringify(await send({ type: "basket", force: true })));
    assert.equal(gh.calls.find((c) => c.query.includes("items(first: 100")).variables.q, "is:open");
    assert.deepEqual(res.groups[0].items.map((i) => [i.number, i.with]), [[1, ["alexk"]]]);
    assert.equal(browser.badge.text, "1");
  });
});
