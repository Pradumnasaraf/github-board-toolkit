import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readFileSync } from "node:fs";
import { fakeCard, loadBoardScript } from "./helpers/sandbox.mjs";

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

describe("cards answered before GitHub recorded the move", () => {
  const card = (column) => ({ closest: () => (column ? { getAttribute: () => column } : null) });
  // The view's columns are the followed field, as the background says once the board asked.
  const resp = (result, over = {}) => ({ statuses: ["In progress"], field: "QA Status", columns: "QA Status", result, ...over });
  const plain = (v) => JSON.parse(JSON.stringify(v));

  test("a card in a status column whose answer says another status is asked again after 5 seconds", () => {
    const { context } = loadBoardScript();
    const found = [{ key: "a/b#1", card: card("In progress") }, { key: "a/b#2", card: card("In progress") }];
    const got = plain(context.staleCards(found, resp({ "a/b#1": { status: "Todo" }, "a/b#2": { status: "In progress", login: "sam" } })));
    assert.deepEqual(got.map((x) => [x.key, x.wait]), [["a/b#1", 5000]]);
  });

  test("a slow move is tried with growing waits, one at a time, then it stops", () => {
    const { context, timers } = loadBoardScript();
    const found = [{ key: "a/b#1", card: card("In progress") }];
    const r = resp({ "a/b#1": { status: "Todo" } });
    const waits = [];
    for (let i = 0; i < 6; i++) {
      const got = context.staleCards(found, r);
      context.askAgain(got);
      // Until the wait is over and the answer is in, nothing more is planned.
      context.answered(["a/b#1"]);
      assert.equal(context.staleCards(found, r).length, 0);
      waits.push(...plain(got).map((x) => x.wait));
      timers.splice(0).forEach((t) => t.fn());
      context.answered(["a/b#1"]);
    }
    assert.deepEqual(waits, [5000, 15000, 45000, 90000]);
  });

  test("a card that left the screen before its try is freed, and tried when it shows again", () => {
    const cardEl = { ...fakeCard("a/b#1"), closest: () => ({ getAttribute: () => "In progress" }) };
    const cards = [cardEl];
    const sent = [];
    const { context, timers } = loadBoardScript({ cards, sendMessage: async (m) => { sent.push(m); return { statuses: ["In progress"], field: "QA Status", ...(m.columns ? { columns: "QA Status" } : {}), result: { "a/b#1": { status: "Todo" } } }; } });
    return (async () => {
      // The first answer makes the board ask which field the columns are; the second says.
      await context.scanOnce();
      assert.equal(timers.filter((t) => t.ms === 5000).length, 0);
      await context.scanOnce();
      assert.equal(sent.filter((m) => m.columns).length, 1);
      assert.equal(timers.filter((t) => t.ms === 5000).length, 1);
      cards.length = 0;
      cards.push(fakeCard("a/b#2"));
      timers.splice(0).forEach((t) => t.ms === 5000 && t.fn());
      await context.scanOnce();
      cards.length = 0;
      cards.push(cardEl);
      await context.scanOnce();
      assert.equal(timers.filter((t) => t.ms === 15000).length, 1);
    })();
  });

  test("once the answer matches, a later move to the same column starts over", () => {
    const { context, timers } = loadBoardScript();
    const found = [{ key: "a/b#1", card: card("In progress") }];
    const got = context.staleCards(found, resp({ "a/b#1": { status: "Todo" } }));
    assert.equal(plain(got)[0].wait, 5000);
    context.askAgain(got);
    timers.splice(0).forEach((t) => t.fn());
    context.answered(["a/b#1"]);
    assert.equal(context.staleCards(found, resp({ "a/b#1": { status: "In progress" } })).length, 0);
    assert.equal(plain(context.staleCards(found, resp({ "a/b#1": { status: "Done" } })))[0].wait, 5000);
  });

  test("a pending answer is asked again even when its status matches the column", () => {
    const { context } = loadBoardScript();
    const got = plain(context.staleCards([{ key: "a/b#1", card: card("In progress") }], resp({ "a/b#1": { status: "In progress", login: null, pending: true } })));
    assert.equal(got.length, 1);
  });

  test("a card seen moving whose answer is older than the move is asked again", () => {
    const { context } = loadBoardScript();
    const text = (v) => ({ nodeType: 3, nodeValue: v });
    const moving = (column) => ({ childNodes: [text("b #1")], closest: () => ({ getAttribute: () => column }) });
    const t = Date.now();
    context.changedCards([{ key: "a/b#1", card: moving("Todo") }], t - 10_000);
    context.changedCards([{ key: "a/b#1", card: moving("Done") }], t);
    const found = [{ key: "a/b#1", card: card("Done") }, { key: "a/b#2", card: card("In progress") }];
    const before = new Date(t - 10 * 60_000).toISOString();
    assert.equal(context.staleCards(found, resp({ "a/b#1": { status: "In progress", login: "sam", changedAt: before }, "a/b#2": { status: "In progress" } })).length, 1);
    context.answered(["a/b#1"]);
    // Once the answer has the move, the card is settled.
    assert.equal(context.staleCards(found, resp({ "a/b#1": { status: "Done", changedAt: new Date(t).toISOString() }, "a/b#2": { status: "In progress" } })).length, 0);
  });

  test("on a view whose columns are another field, only pending answers are asked again", () => {
    const { context } = loadBoardScript();
    const found = [{ key: "a/b#1", card: card("In progress") }, { key: "a/b#2", card: card("In progress") }];
    const other = { columns: "Status", field: "QA Status" };
    const got = plain(context.staleCards(found, resp({ "a/b#1": { status: "Done" }, "a/b#2": { status: "In progress", pending: true } }, other)));
    assert.deepEqual(got.map((x) => x.key), ["a/b#2"]);
  });

  test("the first answer that needs it makes the board ask which field the columns are", async () => {
    const sent = [];
    const el = { ...fakeCard("a/b#1"), closest: () => ({ getAttribute: () => "In progress" }) };
    const { context } = loadBoardScript({ cards: [el], sendMessage: async (m) => { sent.push(m); return { statuses: ["In progress"], field: "QA Status", ...(m.columns ? { columns: "QA Status" } : {}), result: { "a/b#1": { status: "Todo" } } }; } });
    await context.scanOnce();
    await context.scanOnce();
    const lookups = sent.filter((m) => m.type === "lookup");
    assert.deepEqual(lookups.map((m) => m.columns === true), [false, true]);
  });

  test("a view whose columns are another field costs one question per page and no rechecks", async () => {
    const cards = Array.from({ length: 25 }, (_, i) => ({ ...fakeCard(`a/b#${i + 1}`), closest: () => ({ getAttribute: () => "Done" }) }));
    const sent = [];
    const result = Object.fromEntries(cards.map((_, i) => [`a/b#${i + 1}`, { status: "Todo" }]));
    const { context, timers } = loadBoardScript({ cards, sendMessage: async (m) => { sent.push(m); return { statuses: ["Todo", "Done"], field: "QA Status", ...(m.columns ? { columns: "Status" } : {}), result }; } });
    for (let i = 0; i < 4; i++) await context.scanOnce();
    timers.splice(0).forEach((t) => t.ms >= 5000 && t.fn());
    await context.scanOnce();
    const lookups = sent.filter((m) => m.type === "lookup");
    assert.equal(lookups.filter((m) => m.columns).length, 1);
    assert.equal(lookups.filter((m) => m.fresh?.length).length, 0);
  });

  test("when the column question gets no answer, it is not asked again on this page", async () => {
    const el = { ...fakeCard("a/b#1"), closest: () => ({ getAttribute: () => "In progress" }) };
    const sent = [];
    const { context } = loadBoardScript({ cards: [el], sendMessage: async (m) => { sent.push(m); return { statuses: ["In progress"], field: "QA Status", result: { "a/b#1": { status: "Todo" } } }; } });
    for (let i = 0; i < 5; i++) await context.scanOnce();
    assert.equal(sent.filter((m) => m.columns).length, 1);
  });

  test("a moved card waiting for GitHub gets one timer, not two", async () => {
    const text = (v) => ({ nodeType: 3, nodeValue: v });
    let column = "Todo";
    const el = { ...fakeCard("a/b#1"), childNodes: [text("b #1 Fix")], closest: () => ({ getAttribute: () => column }) };
    const answer = (m) => ({ statuses: ["In progress"], field: "QA Status", ...(m.columns ? { columns: "QA Status" } : {}), result: { "a/b#1": { status: "In progress", pending: column === "In progress" } } });
    let t = Date.now();
    const { context, timers } = loadBoardScript({ cards: [el], sendMessage: async (m) => answer(m), now: () => t });
    await context.scanOnce();
    column = "In progress";
    // The pending answer plans a try in 5 seconds.
    await context.scanOnce();
    assert.equal(timers.filter((x) => x.ms === 5000).length, 1);
    // Once the move has settled, the board would ask again in 5 seconds too, but one is planned.
    t += 4000;
    await context.scanOnce();
    assert.equal(timers.filter((x) => x.ms === 5000).length, 1);
  });

  test("the first move on a page gets one try, and the rest once the columns are known", async () => {
    const text = (v) => ({ nodeType: 3, nodeValue: v });
    let column = "In progress";
    const sent = [];
    const el = { ...fakeCard("a/b#1"), childNodes: [text("b #1 Fix")], closest: () => ({ getAttribute: () => column }) };
    const old = "2026-01-01T00:00:00Z";
    const answer = (m) => ({ statuses: ["In progress"], field: "QA Status", ...(m.columns ? { columns: "QA Status" } : {}), result: { "a/b#1": { status: "In progress", login: null, changedAt: old } } });
    let t = Date.now();
    const { context, timers } = loadBoardScript({ cards: [el], sendMessage: async (m) => { sent.push(m); return answer(m); }, now: () => t });
    await context.scanOnce();
    column = "Backlog";
    // The answer is older than the move and the columns are not known yet: the board asks which
    // field they are, and the card gets its one try in 5 seconds.
    await context.scanOnce();
    assert.equal(timers.filter((x) => x.ms === 5000).length, 1);
    t += 4000;
    await context.scanOnce();
    assert.equal(sent.filter((m) => m.columns).length, 1);
    // The columns are your field: the same try goes on, with no second timer.
    assert.equal(timers.filter((x) => x.ms === 5000).length, 1);
    // After that try, the next ones follow the growing waits.
    timers.splice(0).forEach((x) => x.ms === 5000 && x.fn());
    await context.scanOnce();
    assert.equal(timers.filter((x) => x.ms === 15000).length, 1);
  });

  test("an error on the lookup that asked which field the columns are asks again", async () => {
    const el = { ...fakeCard("a/b#1"), closest: () => ({ getAttribute: () => "In progress" }) };
    const sent = [];
    let fail = true;
    const { context } = loadBoardScript({ cards: [el], sendMessage: async (m) => {
      sent.push(m);
      if (m.columns && fail) {
        fail = false;
        return { error: "GitHub API responded with HTTP 502.", result: {} };
      }
      return { statuses: ["In progress"], field: "QA Status", ...(m.columns ? { columns: "QA Status" } : {}), result: { "a/b#1": { status: "Todo" } } };
    } });
    for (let i = 0; i < 4; i++) await context.scanOnce();
    assert.equal(sent.filter((m) => m.columns).length, 2);
  });

  test("with badges off nothing is asked again, since no status is drawn", () => {
    const { context } = loadBoardScript();
    const got = context.staleCards([{ key: "a/b#1", card: card("In progress") }], resp({ "a/b#1": { status: "In progress", pending: true } }, { features: { badges: false } }));
    assert.equal(got.length, 0);
  });

  test("cards waiting to be asked that the answer already brought fresh are not asked again", async () => {
    const cards = Array.from({ length: 25 }, (_, i) => ({ ...fakeCard(`a/b#${i + 1}`), closest: () => ({ getAttribute: () => "In progress" }) }));
    const sent = [];
    let t = Date.now();
    let ts = t;
    const { context, timers } = loadBoardScript({ now: () => t, cards, sendMessage: async (m) => {
      sent.push(m);
      // Each answer says when the background fetched it; every card is still waiting for GitHub.
      return { statuses: ["In progress"], field: "QA Status", result: Object.fromEntries(cards.map((_, i) => [`a/b#${i + 1}`, { status: "In progress", pending: true, ts }])) };
    } });
    await context.scanOnce();
    // 25 tries come due at once, more than one lookup takes.
    t += 5000;
    timers.splice(0).forEach((x) => x.ms === 5000 && x.fn());
    // The background had fetched every card again in the meantime (its pending answers ran out).
    ts = t + 1;
    await context.scanOnce();
    await context.scanOnce();
    const asked = sent.filter((m) => m.type === "lookup").map((m) => m.fresh?.length || 0);
    assert.deepEqual(asked, [0, 10, 0]);
  });

  test("a second move within a minute is still told from the first", async () => {
    const text = (v) => ({ nodeType: 3, nodeValue: v });
    let column = "Todo";
    const el = { ...fakeCard("a/b#1"), childNodes: [text("b #1 Fix")], closest: () => ({ getAttribute: () => column }) };
    let t = Date.now();
    // The first move was logged 20 seconds ago; the second is not logged yet.
    const first = new Date(t - 20_000).toISOString();
    const { context, timers } = loadBoardScript({ cards: [el], now: () => t, sendMessage: async (m) => (
      { statuses: ["In progress"], field: "QA Status", ...(m.columns ? { columns: "QA Status" } : {}), result: { "a/b#1": { status: "In progress", login: null, changedAt: first } } }) });
    await context.scanOnce();
    column = "Done";
    await context.scanOnce();
    // Inside the clock slack, yet older than this move: it gets its try.
    assert.equal(timers.filter((x) => x.ms === 5000).length, 1);
  });

  test("opening a card's side panel keeps the plans", () => {
    const { context, location } = loadBoardScript();
    const found = [{ key: "a/b#1", card: card("In progress") }];
    assert.equal(context.staleCards(found, resp({ "a/b#1": { status: "Todo" } })).length, 1);
    location.search = "?pane=issue&itemId=1";
    // Still waiting for its try: nothing new is planned (a dropped plan would start over at once).
    assert.equal(context.staleCards(found, resp({ "a/b#1": { status: "Todo" } })).length, 0);
  });

  test("on a view known to be another field, a move does not ask GitHub", async () => {
    const text = (v) => ({ nodeType: 3, nodeValue: v });
    let column = "Todo";
    const el = { ...fakeCard("a/b#1"), childNodes: [text("b #1 Fix")], closest: () => ({ getAttribute: () => column }) };
    const sent = [];
    let t = Date.now();
    const { context } = loadBoardScript({ cards: [el], now: () => t, sendMessage: async (m) => {
      sent.push(m);
      return { statuses: ["Todo"], field: "QA Status", ...(m.columns ? { columns: "Status" } : {}), result: { "a/b#1": { status: "In progress" } } };
    } });
    // A card in a status column with another status: the board asks which field the columns are.
    await context.scanOnce();
    await context.scanOnce();
    assert.equal(sent.filter((m) => m.columns).length, 1);
    column = "Done";
    await context.scanOnce();
    t += 4000;
    await context.scanOnce();
    assert.equal(sent.filter((m) => m.fresh?.length).length, 0);
  });

  test("columns that are not one of your statuses, and Who worked on it, ask nothing", () => {
    const { context } = loadBoardScript();
    // Answers that would be wrong in a status column.
    const found = [{ key: "a/b#1", card: card("Done") }, { key: "a/b#2", card: card(null) }];
    assert.equal(context.staleCards(found, resp({ "a/b#1": { status: "Todo" }, "a/b#2": { status: "Todo" } })).length, 0);
    const inStatus = [{ key: "a/b#3", card: card("In progress") }];
    assert.equal(context.staleCards(inStatus, resp({ "a/b#3": { status: "Todo" } }, { track: "activity" })).length, 0);
    // The same answer outside Who worked on it is asked again, so the checks above are what stop it.
    assert.equal(context.staleCards(inStatus, resp({ "a/b#3": { status: "Todo" } })).length, 1);
  });

  test("a card moved again drops the plan for its old column", () => {
    const { context, timers } = loadBoardScript();
    let column = "In progress";
    const found = [{ key: "a/b#1", card: { closest: () => ({ getAttribute: () => column }) } }];
    context.askAgain(context.staleCards(found, resp({ "a/b#1": { status: "Todo" } })));
    column = "Todo";
    context.askAgain(context.staleCards(found, resp({ "a/b#1": { status: "In progress" } }, { statuses: ["In progress", "Todo"] })));
    timers.splice(0).forEach((x) => x.fn());
    // Only the plan for the column it is in now asks.
    assert.equal(timers.length, 1);
  });

  test("an error while drawing does not ask GitHub again", async () => {
    let broken = false;
    const el = { ...fakeCard("a/b#1"), closest: () => ({ getAttribute: () => "In progress" }), classList: { toggle: () => { if (broken) throw new Error("broken page"); } } };
    const sent = [];
    const { context, timers } = loadBoardScript({ cards: [el], sendMessage: async (m) => { sent.push(m); return { statuses: ["In progress"], field: "QA Status", result: { "a/b#1": { status: "In progress", pending: true } } }; } });
    // A pending answer plans a try; it comes due, and the page then breaks while drawing.
    await context.scanOnce();
    timers.splice(0).forEach((x) => x.ms === 5000 && x.fn());
    broken = true;
    for (let i = 0; i < 4; i++) await context.scanOnce();
    // The due try is sent once; the drawing errors do not send it again.
    assert.equal(sent.filter((m) => m.fresh?.length).length, 1);
  });
});
