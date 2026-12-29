import assert from "node:assert/strict";
import { test } from "node:test";
import { gitOptions } from "../src/components/config/git-accounts.ts";

const account = (creator: string, id: string, group: string) => ({
  label: "demo",
  creator,
  username: "demo-" + id,
  domain: "github.com",
  can_write: false,
  groups: [{ id: group, name: group, can_write: false }],
});
const entries = [
  account("alice", "00001111", "Normal"),
  account("bob", "00002222", "Normal"),
  account("bob", "00003333", "Team"),
];
test("same label retains distinct aliases, creator and group", () => {
  const options = gitOptions(entries, "github.com", "Normal");
  assert.deepEqual(
    options.map((o) => o.value),
    ["demo-00001111", "demo-00002222"],
  );
  assert.match(
    options[0].label,
    /demo · @alice · #00001111 · Normal · Read only/,
  );
  assert.match(options[1].label, /@bob/);
});
test("missing, ungranted or mismatched context exposes no accounts", () => {
  for (const id of [null, "Other"])
    assert.deepEqual(gitOptions(entries, "github.com", id), []);
  assert.deepEqual(gitOptions(entries, "example.com", "Normal"), []);
});
test("write rights in another group do not change this group's label", () => {
  const shared = {
    ...entries[0],
    can_write: true,
    groups: [
      ...entries[0].groups,
      { id: "Team", name: "Team", can_write: true },
    ],
  };
  assert.match(
    gitOptions([shared], "github.com", "Normal")[0].label,
    /Read only/,
  );
  assert.match(
    gitOptions([shared], "github.com", "Team")[0].label,
    /Read and write/,
  );
});
