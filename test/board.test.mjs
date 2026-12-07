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
