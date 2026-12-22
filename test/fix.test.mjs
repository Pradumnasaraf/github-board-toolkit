import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { event, fakeGitHub, issue, loadBoardScript, loadServiceWorker } from "./helpers/sandbox.mjs";

const plain = (v) => JSON.parse(JSON.stringify(v));
const sha = (c) => c.repeat(40);

// A closing pull request as GitHub returns it.
const pr = (number, state, { repo = "acme-labs/app", base = "main", main = "main", draft = false, merged = "2026-12-21T14:02:00Z" } = {}) => ({
  number,
  state,
  isDraft: draft,
  baseRefName: base,
  mergedAt: state === "MERGED" ? merged : null,
  mergeCommit: state === "MERGED" ? { oid: sha("a") } : null,
  repository: { nameWithOwner: repo, defaultBranchRef: { name: main } },
});

describe("Fix status chip", () => {
  const { context } = loadServiceWorker();
  const chip = (nodes, repo = "acme-labs/app") => plain(context.fixChip(nodes, repo));

  test("one merged pull request", () => {
    const c = chip([pr(431, "MERGED")]);
    assert.deepEqual([c.kind, c.text], ["merged", "Fix merged #431"]);
    assert.match(c.title, /acme-labs\/app#431: merged into main on 2026-12-21, commit aaaaaaa/);
    assert.match(c.title, /not the same as in an image/);
  });

  test("several merged pull requests are listed, then counted", () => {
    assert.equal(chip([pr(402, "MERGED"), pr(405, "MERGED")]).text, "Fixes merged #402, #405");
    assert.equal(chip([1, 2, 3, 4, 5].map((n) => pr(n, "MERGED"))).text, "Fixes merged #1, #2, #3 +2");
  });

  test("merged into a branch other than the default says where", () => {
    assert.equal(chip([pr(440, "MERGED", { base: "release-1.4" })]).text, "Fix merged #440 into release-1.4");
    // Different branches: the hover says where, the chip does not pick one.
    assert.equal(chip([pr(1, "MERGED", { base: "release-1.4" }), pr(2, "MERGED")]).text, "Fixes merged #1, #2");
  });

  test("another repository shows its name, and its owner when that differs too", () => {
    assert.equal(chip([pr(829, "MERGED", { repo: "acme-labs/core" })]).text, "Fix merged core#829");
    assert.equal(chip([pr(9, "MERGED", { repo: "globex/lib" })]).text, "Fix merged globex/lib#9");
  });

  test("one merged and one open is not shown as merged", () => {
    const c = chip([pr(1, "MERGED"), pr(2, "OPEN")]);
    assert.deepEqual([c.kind, c.text], ["partial", "1 of 2 fixes merged"]);
    assert.match(c.title, /#1: merged/);
    assert.match(c.title, /#2: open into main/);
  });

  test("open and draft pull requests", () => {
    assert.deepEqual(Object.values(chip([pr(433, "OPEN")])).slice(0, 2), ["open", "Fix PR open #433"]);
    assert.equal(chip([pr(433, "OPEN", { draft: true })]).text, "Fix PR draft #433");
    assert.equal(chip([pr(1, "OPEN", { draft: true }), pr(2, "OPEN")]).text, "Fix PRs open #1, #2");
  });

  test("a closed attempt is ignored once another pull request is merged or open", () => {
    assert.equal(chip([pr(391, "CLOSED"), pr(392, "MERGED")]).text, "Fix merged #392");
    assert.doesNotMatch(chip([pr(391, "CLOSED"), pr(392, "OPEN")]).title, /#391/);
  });

  test("only closed pull requests", () => {
    const c = chip([pr(391, "CLOSED")]);
    assert.deepEqual([c.kind, c.text], ["closed", "Fix PR closed, not merged #391"]);
  });

  test("no closing pull request", () => {
    assert.deepEqual([chip([]).kind, chip([]).text], ["none", "No linked PR"]);
  });

  test("broken entries are skipped", () => {
    assert.equal(chip([null, { number: 5, state: "MERGED" }, pr(6, "MERGED")]).text, "Fix merged #6");
  });
});

describe("Fix status settings and requests", () => {
  const answer = (nodes) => () => ({ i0: { issue: { ...issue({ events: [event("Status", "To test", "sam", "2026-12-01T00:00:00Z")] }), closedByPullRequestsReferences: { nodes } } } });
  const ON = { token: "t", field: "Status", fixOn: true, fixStatuses: "To test" };

  test("on only with the switch and a status", async () => {
    const on = async (storage) => (await loadServiceWorker({ storage }).context.getSettings()).features.fix;
    assert.equal(await on({ fixOn: true, fixStatuses: "To test" }), true);
    assert.equal(await on({ fixOn: false, fixStatuses: "To test" }), false);
    assert.equal(await on({ fixOn: true, fixStatuses: "" }), false);
  });

  test("closing pull requests are asked for only when it is on, in the same request", async () => {
    const off = fakeGitHub(answer([]));
    await loadServiceWorker({ storage: { token: "t" }, fetch: off.fetch }).send({ type: "lookup", keys: ["acme-labs/app#1"] });
    assert.ok(!off.calls[0].query.includes("closedByPullRequestsReferences"));
    const on = fakeGitHub(answer([pr(7, "MERGED")]));
    const res = plain(await loadServiceWorker({ storage: ON, fetch: on.fetch }).send({ type: "lookup", keys: ["acme-labs/app#1"] }));
    assert.equal(on.calls.length, 1);
    assert.ok(on.calls[0].query.includes("closedByPullRequestsReferences(first: 10, includeClosedPrs: true)"));
    assert.equal(res.result["acme-labs/app#1"].fix.text, "Fix merged #7");
    assert.deepEqual([res.fixStatuses, res.fixNoPr], [["To test"], true]);
  });

  test("Fix status alone still asks GitHub about the cards", async () => {
    const gh = fakeGitHub(answer([]));
    await loadServiceWorker({ storage: { ...ON, badgesOn: false }, fetch: gh.fetch }).send({ type: "lookup", keys: ["acme-labs/app#1"] });
    assert.equal(gh.calls.length, 1);
  });

  test("Who worked on it mode keeps the status, so the chip can show", async () => {
    const gh = fakeGitHub(answer([pr(7, "OPEN")]));
    const storage = { ...ON, project: "acme-labs/7", track: "activity", watch: "sam" };
    const res = plain(await loadServiceWorker({ storage, fetch: gh.fetch }).send({ type: "lookup", keys: ["acme-labs/app#1"] }));
    const card = res.result["acme-labs/app#1"];
    assert.deepEqual([card.status, card.fix.text], ["To test", "Fix PR open #7"]);
  });
});

describe("Fix status on the board", () => {
  const { context } = loadBoardScript();
  const fix = { kind: "merged", text: "Fix merged #7", title: "x" };
  const mode = { fixStatuses: ["To test"], fixNoPr: true };
  const pick = (info, features = { fix: true }, m = mode) => plain(context.fixFor(info, features, m));

  test("shown only on cards in the chosen statuses", () => {
    assert.equal(pick({ status: "to test", fix }).text, "Fix merged #7");
    assert.equal(pick({ status: "In progress", fix }), null);
  });

  test("hidden when the feature is off or the answer is unknown", () => {
    assert.equal(pick({ status: "To test", fix }, { fix: false }), null);
    assert.equal(pick({ status: "To test", fix: { kind: "made-up", text: "x" } }), null);
  });

  test("No linked PR follows its checkbox", () => {
    const none = { kind: "none", text: "No linked PR" };
    assert.equal(pick({ status: "To test", fix: none }).text, "No linked PR");
    assert.equal(pick({ status: "To test", fix: none }, { fix: true }, { ...mode, fixNoPr: false }), null);
  });
});
