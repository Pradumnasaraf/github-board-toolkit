import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

const read = (file) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");

// A page script that looks up a missing element breaks the whole page, and nothing else would notice.
describe("page scripts match their pages", () => {
  for (const [script, page] of [["options/options.js", "options/options.html"], ["popup/popup.js", "popup/popup.html"]]) {
    test(`every element ${script} looks up exists in ${page}`, () => {
      const html = read(page);
      const ids = [...read(script).matchAll(/(?:\$|getElementById)\("([\w-]+)"\)/g)].map((m) => m[1]);
      assert.ok(ids.length > 0);
      const missing = [...new Set(ids)].filter((id) => !new RegExp(`id="${id}"`).test(html));
      assert.deepEqual(missing, []);
    });
  }
});
