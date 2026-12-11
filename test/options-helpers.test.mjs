import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import vm from "node:vm";

const context = vm.createContext({});
vm.runInContext(readFileSync(new URL("../src/options/helpers.js", import.meta.url), "utf8"), context);
const plain = (v) => JSON.parse(JSON.stringify(v));

describe("project link", () => {
  test("a project link, a view link or owner/number all work", () => {
    assert.deepEqual(plain(context.parseProjectLink("https://github.com/orgs/acme-labs/projects/7")), { kind: "orgs", owner: "acme-labs", number: 7 });
    assert.deepEqual(plain(context.parseProjectLink("github.com/orgs/acme-labs/projects/7/views/3?filterQuery=x")), { kind: "orgs", owner: "acme-labs", number: 7 });
    assert.deepEqual(plain(context.parseProjectLink("https://github.com/users/samlee/projects/2")), { kind: "users", owner: "samlee", number: 2 });
    assert.deepEqual(plain(context.parseProjectLink(" acme-labs/7 ")), { kind: "", owner: "acme-labs", number: 7 });
  });

  test("other links and text are not taken", () => {
    for (const t of ["https://github.com/acme-labs/web/issues/7", "https://github.com/acme-labs/web", "acme labs/7", "https://github.com/orgs/acme/projects/7x", "", "7"]) {
      assert.equal(context.parseProjectLink(t), null, t);
    }
  });

  test("a saved project shows as its link, a user's project too when its link was saved", () => {
    assert.equal(context.projectLink("acme-labs/7"), "https://github.com/orgs/acme-labs/projects/7");
    assert.equal(context.projectLink("samlee/2", "https://github.com/users/samlee/projects/2"), "https://github.com/users/samlee/projects/2");
    // A saved link for another project is not borrowed.
    assert.equal(context.projectLink("acme-labs/7", "https://github.com/users/samlee/projects/2"), "https://github.com/orgs/acme-labs/projects/7");
    assert.equal(context.projectLink(""), "");
  });
});

describe("token on paste", () => {
  test("GitHub tokens are recognised", () => {
    assert.ok(context.looksLikeToken(`ghp_${"a".repeat(36)}`));
    assert.ok(context.looksLikeToken(`github_pat_${"A1_".repeat(20)}`));
    assert.ok(context.looksLikeToken(` gho_${"b".repeat(36)} `));
  });

  test("anything else is not", () => {
    for (const t of ["hello", "ghp_short", "https://github.com", `xyz_${"a".repeat(36)}`]) assert.equal(context.looksLikeToken(t), false, t);
  });
});

describe("statuses match the board", () => {
  const choices = ["In progress", "Waiting for clarification", "Done"];

  test("a known value takes the board's spelling", () => {
    assert.equal(context.matchChoice("in PROGRESS", choices), "In progress");
  });

  test("an unknown value is refused", () => {
    assert.equal(context.matchChoice("mnk", choices), null);
  });

  test("with no list from the board, anything typed is kept, as before", () => {
    assert.equal(context.matchChoice("mnk", []), "mnk");
    assert.equal(context.matchChoice("  ", []), null);
  });
});
