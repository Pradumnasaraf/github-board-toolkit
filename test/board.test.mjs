import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readFileSync } from "node:fs";
import { loadBoardScript } from "./helpers/sandbox.mjs";

const PALETTE = ["#a78bfa", "#fb923c", "#2dd4bf", "#facc15", "#f87171", "#818cf8", "#4ade80"];

describe("person colours", () => {
  const { context } = loadBoardScript();

  test("a colour from the settings wins", () => {
    assert.equal(context.personColor("SamLee", { samlee: { name: "Sam", color: "#38bdf8" } }), "#38bdf8");
  });

  test("everyone else gets a stable colour from the palette", () => {
    const a = context.personColor("someone", {});
    assert.equal(context.personColor("someone", {}), a);
    assert.equal(context.personColor("SOMEONE", {}), a);
    assert.ok(PALETTE.includes(a));
  });

  test("a name without a colour still gets a palette colour", () => {
    assert.ok(PALETTE.includes(context.personColor("alexk", { alexk: { name: "Alex", color: null } })));
  });
});

describe("settings preview colours", () => {
  test("the settings page uses the same automatic palette as the board", () => {
    const list = (file, name) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8").match(new RegExp(`${name} = (\\[[^\\]]+\\])`))[1];
    assert.equal(list("options/options.js", "AUTO_COLORS"), list("content/board-badges.js", "PALETTE"));
  });
});

describe("settings drawings", () => {
  test("the copy icon in the Copy link drawing is the board's own icon", () => {
    const list = (file) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8").match(/const COPY_PATHS = (\[[^\]]+\])/)[1];
    assert.equal(list("options/options.js"), list("content/board-badges.js"));
  });
});

describe("Who worked on it on the board", () => {
  const { context } = loadBoardScript();

  test("names stay readable: dark text on light colours, white on dark ones", () => {
    assert.equal(context.textOn("#facc15"), "#1f2328");
    assert.equal(context.textOn("#4ade80"), "#1f2328");
    assert.equal(context.textOn("#818cf8"), "#fff");
    assert.equal(context.textOn("#1f2328"), "#fff");
    assert.equal(context.textOn("nonsense"), "#fff");
  });

  test("the panel says what each person did, in plain words", () => {
    assert.equal(context.didText({ comments: 3, move: 1 }), "3 comments, 1 move");
    assert.equal(context.didText({ assign: 2, open: 1, labels: 1 }), "2 assignment changes, opened it, 1 label change");
  });

  test("the board view comes from the page link", () => {
    assert.deepEqual(JSON.parse(JSON.stringify(context.currentView())), { owner: "acme-labs", number: 7, view: 3 });
  });
});

describe("cards that change on screen", () => {
  const text = (value) => ({ nodeType: 3, nodeValue: value });
  const fakeCard = (value, column) => ({ childNodes: [text(value)], closest: () => (column ? { getAttribute: () => column } : null) });

  test("a card moved to another column counts once it has settled", () => {
    const { context } = loadBoardScript();
    const t = 1_000_000;
    assert.equal(context.changedCards([{ key: "a/b#1", card: fakeCard("b #1 Fix", "Todo") }], t).size, 0);
    // Moved within the first seconds (still loading): does not count.
    assert.equal(context.changedCards([{ key: "a/b#1", card: fakeCard("b #1 Fix", "Doing") }], t + 500).size, 0);
    // Moved later: counts, once.
    assert.deepEqual([...context.changedCards([{ key: "a/b#1", card: fakeCard("b #1 Fix", "Done") }], t + 10_000)], ["a/b#1"]);
    assert.equal(context.changedCards([{ key: "a/b#1", card: fakeCard("b #1 Fix", "Done") }], t + 20_000).size, 0);
  });

  test("a card edited in place counts", () => {
    const { context } = loadBoardScript();
    const card = fakeCard("b #1 Fix", "Todo");
    context.changedCards([{ key: "a/b#1", card }], 0);
    card.childNodes = [text("b #1 Fix P0")];
    assert.deepEqual([...context.changedCards([{ key: "a/b#1", card }], 10_000)], ["a/b#1"]);
  });

  test("a card GitHub redraws in the same column (scrolling, loading) does not count, even half drawn", () => {
    const { context } = loadBoardScript();
    context.changedCards([{ key: "a/b#1", card: fakeCard("b #1 Fix P0", "Todo") }], 0);
    assert.equal(context.changedCards([{ key: "a/b#1", card: fakeCard("b #1", "Todo") }], 10_000).size, 0);
    assert.equal(context.changedCards([{ key: "a/b#1", card: fakeCard("b #1 Fix P0", "Todo") }], 20_000).size, 0);
  });

  test("what the extension draws into a card does not count, even when the title has the same words", () => {
    const { context } = loadBoardScript();
    const card = fakeCard("b #1 Sam's login bug", "Todo");
    context.changedCards([{ key: "a/b#1", card }], 0);
    const badge = { nodeType: 1, classList: { contains: (c) => c === "qgt-line" }, childNodes: [text("Sam")] };
    card.childNodes = [text("b #1 "), badge, text("Sam's login bug")];
    assert.equal(context.changedCards([{ key: "a/b#1", card }], 10_000).size, 0);
  });
});
