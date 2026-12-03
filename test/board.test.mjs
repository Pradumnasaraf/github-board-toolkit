import assert from "node:assert/strict";
import { describe, test } from "node:test";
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
