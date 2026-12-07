import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { event, fakeGitHub, issue, loadServiceWorker } from "./helpers/sandbox.mjs";

const plain = (v) => JSON.parse(JSON.stringify(v));
const sha = (c) => c.repeat(40);

const DEVELOP = { name: "develop", kind: "branch", repo: "acme-labs/app", workflow: "build.yml", job: "Publish Docker", branch: "develop" };
const ENTERPRISE = { name: "EE develop", kind: "branch", repo: "acme-labs/app-ee", workflow: "build.yml", job: "Publish Docker", branch: "develop", fromRepo: "acme-labs/app", fromWorkflow: "build.yml", fromJob: "Publish Maven" };
const PR_IMAGE = { name: "PR image", kind: "pr", repo: "acme-labs/app", workflow: "pr.yml", job: "PR docker image" };

const run = (id, head, status = "completed") => ({ id, head_sha: head, status, html_url: `https://github.com/run/${id}` });
const job = (name, conclusion, started = "2026-12-01T10:00:00Z", completed = "2026-12-01T10:30:00Z", status = "completed") =>
  ({ name, status, conclusion, started_at: started, completed_at: completed });

// A fake GitHub Actions: runs per workflow URL, jobs per run id, compare answers per "base...head".
function actions({ runs = {}, jobs = {}, compare = {} }) {
  return (q, v, url) => {
    if (q !== null) return {};
    const u = new URL(url);
    const m = u.pathname.match(/\/actions\/runs\/(\d+)\/jobs$/);
    if (m) return { jobs: jobs[m[1]] || [] };
    const c = u.pathname.match(/\/compare\/([0-9a-f]+)\.\.\.([0-9a-f]+)$/);
    if (c) return compare[`${c[1]}...${c[2]}`] ? { status: compare[`${c[1]}...${c[2]}`] } : { status: 404 };
    for (const [key, list] of Object.entries(runs)) if (u.pathname.endsWith(key)) return { workflow_runs: typeof list === "function" ? list(u) : list };
    return { status: 404 };
  };
}

const card = (prs) => ({ status: "To test", prs });
const merged = (number, merge, repo = "acme-labs/app") => ({ repo, number, state: "MERGED", head: sha("e"), merge });
const open = (number, head, repo = "acme-labs/app") => ({ repo, number, state: "OPEN", head, merge: "" });

describe("Fix in image settings", () => {
  const { context } = loadServiceWorker();

  test("unfinished rows are skipped and names default", () => {
    const rows = plain(context.parseImages([
      { kind: "branch", repo: "acme-labs/app", workflow: "build.yml", job: "Publish", branch: "main" },
      { kind: "branch", repo: "acme-labs/app", workflow: "build.yml", job: "Publish" }, // no branch
      { kind: "pr", repo: "not a repo", workflow: "pr.yml", job: "Image" },
      { kind: "pr", repo: "acme-labs/app", workflow: "pr.yml", job: "Image", branch: "ignored", fromRepo: "acme-labs/core", fromWorkflow: "x.yml", fromJob: "y" },
      null,
    ]));
    assert.deepEqual(rows, [
      { name: "main", kind: "branch", repo: "acme-labs/app", workflow: "build.yml", job: "Publish", branch: "main" },
      { name: "PR image", kind: "pr", repo: "acme-labs/app", workflow: "pr.yml", job: "Image", branch: "" },
    ]);
  });

  test("another repository counts only when all three parts are set", () => {
    const [full] = plain(context.parseImages([ENTERPRISE]));
    assert.deepEqual(full.from, { repo: "acme-labs/app", workflow: "build.yml", job: "Publish Maven", branch: "develop" });
    const [half] = plain(context.parseImages([{ ...ENTERPRISE, fromJob: "" }]));
    assert.equal(half.from, undefined);
  });

  test("on only with the switch, an image and a status", async () => {
    const on = async (storage) => (await loadServiceWorker({ storage }).context.getSettings()).features.images;
    assert.equal(await on({ imagesOn: true, images: [DEVELOP], imageStatuses: "To test" }), true);
    assert.equal(await on({ imagesOn: false, images: [DEVELOP], imageStatuses: "To test" }), false);
    assert.equal(await on({ imagesOn: true, images: [], imageStatuses: "To test" }), false);
    assert.equal(await on({ imagesOn: true, images: [DEVELOP], imageStatuses: "" }), false);
  });
});

describe("closing pull requests", () => {
  test("asked for only when Fix in image is on", async () => {
    const answer = () => ({ i0: { issue: issue({ events: [event("Status", "To test", "sam", "2026-12-01T00:00:00Z")] }) } });
    const off = fakeGitHub(answer);
    await loadServiceWorker({ storage: { token: "t" }, fetch: off.fetch }).send({ type: "lookup", keys: ["acme-labs/app#1"] });
    assert.ok(!off.calls[0].query.includes("closedByPullRequestsReferences"));
    const on = fakeGitHub(answer);
    await loadServiceWorker({ storage: { token: "t", imagesOn: true, images: [DEVELOP], imageStatuses: "To test" }, fetch: on.fetch }).send({ type: "lookup", keys: ["acme-labs/app#1"] });
    assert.ok(on.calls[0].query.includes("closedByPullRequestsReferences"));
  });

  test("Fix in image alone still asks GitHub about the cards", async () => {
    const gh = fakeGitHub(() => ({ i0: { issue: issue({ events: [event("Status", "To test", "sam", "2026-12-01T00:00:00Z")] }) } }));
    const { send } = loadServiceWorker({ storage: { token: "t", badgesOn: false, imagesOn: true, images: [DEVELOP], imageStatuses: "To test" }, fetch: gh.fetch });
    await send({ type: "lookup", keys: ["acme-labs/app#1"] });
    assert.equal(gh.calls.length, 1);
  });

  test("each card keeps its pull requests' state and commits", () => {
    const { context } = loadServiceWorker();
    const data = {
      ...issue(),
      closedByPullRequestsReferences: { nodes: [
        { number: 5, state: "MERGED", headRefOid: sha("a"), mergeCommit: { oid: sha("b") }, repository: { nameWithOwner: "acme-labs/app" } },
        { number: 6, state: "OPEN", headRefOid: sha("c"), mergeCommit: null, repository: { nameWithOwner: "acme-labs/app-ee" } },
      ] },
    };
    assert.deepEqual(plain(context.summarize(data, { field: "Status" }).prs), [
      { repo: "acme-labs/app", number: 5, state: "MERGED", head: sha("a"), merge: sha("b") },
      { repo: "acme-labs/app-ee", number: 6, state: "OPEN", head: sha("c"), merge: "" },
    ]);
  });
});

describe("job state", () => {
  const { context } = loadServiceWorker();
  const state = (jobs, name = "Publish Docker") => context.jobState(jobs.map((j) => ({ ...j, started: j.started_at, completed: j.completed_at })), name).state;

  test("a reusable workflow's inner jobs count, other jobs do not", () => {
    assert.equal(state([job("Publish Docker / Build", "success"), job("Publish Docker / Push (-slim)", "success"), job("Tests", "failure")]), "ready");
  });
  test("a skipped job did not publish", () => assert.equal(state([job("Publish Docker", "skipped")]), "none"));
  test("a missing job did not publish", () => assert.equal(state([job("Tests", "success")]), "none"));
  test("a running part means building", () => assert.equal(state([job("Publish Docker / Build", "success"), job("Publish Docker / Push", null, null, null, "in_progress")]), "building"));
  test("a failed part means failed", () => assert.equal(state([job("Publish Docker / Build", "success"), job("Publish Docker / Push", "failure")]), "failed"));
  test("a name that only starts the same does not count", () => assert.equal(state([job("Publish Docker images", "success")]), "none"));
});

describe("branch image", () => {
  const setup = (gh, extra = {}) => loadServiceWorker({ storage: { token: "t", imagesOn: true, images: [DEVELOP], imageStatuses: "To test", ...extra }, fetch: gh.fetch });

  test("the fix is in when the newest published commit contains the merge commit", async () => {
    const gh = fakeGitHub(actions({
      runs: { "/workflows/build.yml/runs": [run(2, sha("2")), run(1, sha("1"))] },
      // The newest run failed its tests and skipped publishing, so the image is the older run's.
      jobs: { 2: [job("Tests", "failure"), job("Publish Docker", "skipped")], 1: [job("Publish Docker / Push", "success")] },
      compare: { [`${sha("9")}...${sha("1")}`]: "ahead" },
    }));
    const { context } = setup(gh);
    const [chip] = plain(await context.imageChips("t", card([merged(7, sha("9"))]), (await context.getSettings()).images));
    assert.equal(chip.text, "In develop");
    assert.match(chip.title, /#7 merged as 9999999\. develop image built from 1111111/);
  });

  test("no chip when the image is older than the merge", async () => {
    const gh = fakeGitHub(actions({
      runs: { "/workflows/build.yml/runs": [run(1, sha("1"))] },
      jobs: { 1: [job("Publish Docker", "success")] },
      compare: { [`${sha("9")}...${sha("1")}`]: "behind" },
    }));
    const { context } = setup(gh);
    assert.deepEqual(plain(await context.imageChips("t", card([merged(7, sha("9"))]), (await context.getSettings()).images)), []);
  });

  test("every merged pull request must be in", async () => {
    const gh = fakeGitHub(actions({
      runs: { "/workflows/build.yml/runs": [run(1, sha("1"))] },
      jobs: { 1: [job("Publish Docker", "success")] },
      compare: { [`${sha("8")}...${sha("1")}`]: "ahead", [`${sha("9")}...${sha("1")}`]: "diverged" },
    }));
    const { context } = setup(gh);
    assert.deepEqual(plain(await context.imageChips("t", card([merged(7, sha("8")), merged(8, sha("9"))]), (await context.getSettings()).images)), []);
  });

  test("no published image shows no chip", async () => {
    const gh = fakeGitHub(actions({ runs: { "/workflows/build.yml/runs": [run(1, sha("1"))] }, jobs: { 1: [job("Publish Docker", "skipped")] } }));
    const { context } = setup(gh);
    assert.deepEqual(plain(await context.imageChips("t", card([merged(7, sha("9"))]), (await context.getSettings()).images)), []);
  });

  test("a pull request in a repository no image builds shows nothing", async () => {
    const gh = fakeGitHub(actions({}));
    const { context } = setup(gh);
    assert.deepEqual(plain(await context.imageChips("t", card([merged(7, sha("9"), "acme-labs/docs")]), (await context.getSettings()).images)), []);
    assert.equal(gh.calls.length, 0);
  });

  test("an answer GitHub refuses shows no chip and is reported once", async () => {
    const gh = fakeGitHub(() => ({ status: 404 }));
    const { context } = setup(gh);
    const errors = [];
    assert.deepEqual(plain(await context.imageChips("t", card([merged(7, sha("9"))]), (await context.getSettings()).images, errors)), []);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /^develop: .*cannot read/);
  });

  test("repository and workflow are encoded into the path", async () => {
    const gh = fakeGitHub(actions({ runs: {} }));
    const { context } = setup(gh, { images: [{ ...DEVELOP, workflow: "../../x?y=1", branch: "feat/a b" }] });
    await context.imageChips("t", card([merged(7, sha("9"))]), (await context.getSettings()).images);
    const url = gh.calls[0].url;
    assert.ok(url.startsWith("https://api.github.com/repos/acme-labs/app/actions/workflows/..%2F..%2Fx%3Fy%3D1/runs?branch=feat%2Fa%20b"), url);
  });
});

describe("image that takes code from another repository", () => {
  test("uses the newest package published before the image was built", async () => {
    let created = "";
    const gh = fakeGitHub(actions({
      runs: {
        "/acme-labs/app-ee/actions/workflows/build.yml/runs": [run(20, sha("e"))],
        "/acme-labs/app/actions/workflows/build.yml/runs": (u) => {
          created = u.searchParams.get("created");
          return [run(11, sha("b")), run(10, sha("a"))];
        },
      },
      jobs: {
        20: [job("Publish Docker / Build", "success", "2026-12-01T12:00:00Z", "2026-12-01T12:20:00Z")],
        // Run 11 started before the image but its package finished after: not in the image.
        11: [job("Publish Maven", "success", "2026-12-01T11:50:00Z", "2026-12-01T12:05:00Z")],
        10: [job("Publish Maven", "success", "2026-12-01T11:00:00Z", "2026-12-01T11:10:00Z")],
      },
      compare: { [`${sha("9")}...${sha("a")}`]: "ahead" },
    }));
    const { context } = loadServiceWorker({ storage: { token: "t", imagesOn: true, images: [ENTERPRISE], imageStatuses: "To test" }, fetch: gh.fetch });
    const [chip] = plain(await context.imageChips("t", card([merged(7, sha("9"))]), (await context.getSettings()).images));
    assert.equal(created, "<2026-12-01T12:00:00Z");
    assert.equal(chip.text, "In EE develop");
    assert.match(chip.title, /acme-labs\/app code up to aaaaaaa\. That is an estimate/);
  });

  test("a fix in the image's own repository is compared directly", async () => {
    const gh = fakeGitHub(actions({
      runs: { "/acme-labs/app-ee/actions/workflows/build.yml/runs": [run(20, sha("e"))], "/acme-labs/app/actions/workflows/build.yml/runs": [] },
      jobs: { 20: [job("Publish Docker", "success")] },
      compare: { [`${sha("9")}...${sha("e")}`]: "identical" },
    }));
    const { context } = loadServiceWorker({ storage: { token: "t", imagesOn: true, images: [ENTERPRISE], imageStatuses: "To test" }, fetch: gh.fetch });
    const [chip] = plain(await context.imageChips("t", card([merged(7, sha("9"), "acme-labs/app-ee")]), (await context.getSettings()).images));
    assert.equal(chip.text, "In EE develop");
    assert.ok(gh.calls.some((c) => c.url.includes("/repos/acme-labs/app-ee/compare/")));
  });
});

describe("pull request image", () => {
  const chipFor = async (jobs, prs = [open(5, sha("c"))]) => {
    const gh = fakeGitHub(actions({ runs: { "/workflows/pr.yml/runs": jobs ? [run(30, sha("c"))] : [] }, jobs: { 30: jobs || [] } }));
    const { context } = loadServiceWorker({ storage: { token: "t", imagesOn: true, images: [PR_IMAGE, DEVELOP], imageStatuses: "To test" }, fetch: gh.fetch });
    return { chips: plain(await context.imageChips("t", card(prs), (await context.getSettings()).images)), gh };
  };

  test("in the PR image when the job succeeded on the latest commit", async () => {
    const { chips, gh } = await chipFor([job("PR docker image / Publish", "success")]);
    assert.deepEqual(chips.map((c) => c.text), ["In PR image"]);
    assert.ok(gh.calls[0].url.includes(`head_sha=${sha("c")}`));
  });
  test("no chip while the job runs", async () => {
    assert.deepEqual((await chipFor([job("PR docker image", null, null, null, "in_progress")])).chips, []);
  });
  test("no chip when the job failed", async () => {
    assert.deepEqual((await chipFor([job("PR docker image", "failure")])).chips, []);
  });
  test("no chip when no run has the job on the latest commit", async () => {
    assert.deepEqual((await chipFor(null)).chips, []);
  });
  test("two open pull requests get one chip each", async () => {
    const { chips } = await chipFor([job("PR docker image", "success")], [open(5, sha("c")), open(6, sha("c"))]);
    assert.deepEqual(chips.map((c) => c.text), ["In PR image (#5)", "In PR image (#6)"]);
  });
  test("no open or merged pull request shows no chip", async () => {
    const { chips } = await chipFor(null, [{ repo: "acme-labs/app", number: 5, state: "CLOSED", head: sha("c"), merge: "" }]);
    assert.deepEqual(chips, []);
  });
});

describe("images message", () => {
  const cardAnswer = (status) => ({
    i0: { issue: { ...issue({ events: [event("Status", status, "sam", "2026-12-01T00:00:00Z")] }), closedByPullRequestsReferences: { nodes: [
      { number: 7, state: "MERGED", headRefOid: sha("e"), mergeCommit: { oid: sha("9") }, repository: { nameWithOwner: "acme-labs/app" } },
    ] } } },
  });
  const rest = actions({
    runs: { "/workflows/build.yml/runs": [run(1, sha("1"))] },
    jobs: { 1: [job("Publish Docker", "success")] },
    compare: { [`${sha("9")}...${sha("1")}`]: "ahead" },
  });

  test("only cards in the chosen statuses are checked, and finished answers are reused", async () => {
    let status = "To test";
    const gh = fakeGitHub((q, v, url) => (q === null ? rest(q, v, url) : cardAnswer(status)));
    const storage = { token: "t", field: "Status", imagesOn: true, images: [DEVELOP], imageStatuses: "To test" };
    const { send } = loadServiceWorker({ storage, fetch: gh.fetch });
    await send({ type: "lookup", keys: ["acme-labs/app#1"] });
    const first = await send({ type: "images", keys: ["acme-labs/app#1", "acme-labs/app#2"] });
    assert.deepEqual(plain(first.result["acme-labs/app#1"]).map((c) => c.text), ["In develop"]);
    assert.equal(first.result["acme-labs/app#2"], undefined);
    const rest1 = gh.calls.filter((c) => !c.query).length;
    await send({ type: "images", keys: ["acme-labs/app#1"] });
    assert.equal(gh.calls.filter((c) => !c.query).length, rest1, "second check within minutes asks nothing");

    status = "In progress";
    const other = loadServiceWorker({ storage, fetch: gh.fetch });
    await other.send({ type: "lookup", keys: ["acme-labs/app#1"] });
    assert.deepEqual(plain((await other.send({ type: "images", keys: ["acme-labs/app#1"] })).result), {});
  });

  test("works in Who worked on it mode too, from the same cached answers", async () => {
    const gh = fakeGitHub((q, v, url) => (q === null ? rest(q, v, url) : cardAnswer("To test")));
    const storage = { token: "t", field: "Status", project: "acme-labs/7", track: "activity", watch: "sam", imagesOn: true, images: [DEVELOP], imageStatuses: "To test" };
    const { send } = loadServiceWorker({ storage, fetch: gh.fetch });
    const board = plain(await send({ type: "lookup", keys: ["acme-labs/app#1"] }));
    assert.equal(board.result["acme-labs/app#1"].status, "To test");
    assert.deepEqual(board.imageStatuses, ["To test"]);
    const res = plain(await send({ type: "images", keys: ["acme-labs/app#1"] }));
    assert.deepEqual(res.result["acme-labs/app#1"].map((c) => c.text), ["In develop"]);
  });

  test("a GitHub error comes back once for the board's notice", async () => {
    const gh = fakeGitHub((q) => (q === null ? { status: 404 } : cardAnswer("To test")));
    const { send } = loadServiceWorker({ storage: { token: "t", field: "Status", imagesOn: true, images: [DEVELOP], imageStatuses: "To test" }, fetch: gh.fetch });
    await send({ type: "lookup", keys: ["acme-labs/app#1"] });
    const res = plain(await send({ type: "images", keys: ["acme-labs/app#1"] }));
    assert.deepEqual(res.result, { "acme-labs/app#1": [] });
    assert.match(res.error, /^Fix in image: develop: /);
  });

  test("off answers nothing and asks nothing", async () => {
    const gh = fakeGitHub(() => ({}));
    const { send } = loadServiceWorker({ storage: { token: "t" }, fetch: gh.fetch });
    assert.deepEqual(plain(await send({ type: "images", keys: ["acme-labs/app#1"] })), { result: {} });
    assert.equal(gh.calls.length, 0);
  });

  test("answers survive a worker restart through session storage", async () => {
    const session = {};
    const gh = fakeGitHub((q, v, url) => (q === null ? rest(q, v, url) : cardAnswer("To test")));
    const storage = { token: "t", field: "Status", imagesOn: true, images: [DEVELOP], imageStatuses: "To test" };
    const a = loadServiceWorker({ storage, session, fetch: gh.fetch });
    await a.send({ type: "lookup", keys: ["acme-labs/app#1"] });
    await a.send({ type: "images", keys: ["acme-labs/app#1"] });
    await new Promise((r) => setTimeout(r, 600)); // the store is saved half a second after a change
    const before = gh.calls.filter((c) => !c.query).length;
    const b = loadServiceWorker({ storage, session, fetch: gh.fetch });
    await b.send({ type: "images", keys: ["acme-labs/app#1"] });
    assert.equal(gh.calls.filter((c) => !c.query).length, before);
  });
});
