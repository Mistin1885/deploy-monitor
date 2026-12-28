import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canDelete,
  displayTag,
  imageStatus,
  visibleImages,
  validTargets,
} from "../src/pages/image-policy.ts";
const base = {
  id: "sha256:abc",
  tags: ["web:v1"],
  created: 0,
  size: 1,
  projects: [],
  in_use: false,
  retained: false,
  dangling: false,
};
test("Shared status and protection are independent", () => {
  assert.equal(imageStatus(base), "Available");
  assert.equal(imageStatus({ ...base, in_use: true }), "In Use");
  assert.ok(canDelete(base));
  assert.ok(!canDelete({ ...base, in_use: true }));
  assert.ok(!canDelete({ ...base, retained: true }));
});
test("A hidden selection cannot enter the visible batch", () => {
  const kept = {
    ...base,
    id: "hidden",
    retained: true,
    projects: [{ name: "Demo", id: "1" }],
  };
  const unnamed = { ...base, id: "unnamed", tags: [], dangling: true };
  const rows = [base, kept, unnamed];
  assert.deepEqual(visibleImages(rows, "demo", "History"), [kept]);
  assert.deepEqual(visibleImages(rows, "untagged", "Dangling"), [unnamed]);
  assert.deepEqual(visibleImages(rows, "sha256", null), []);
});
test("Batch targets must be explicit, unique repository tags", () => {
  assert.ok(validTargets(["repo:web", "registry.local:5000/a:v1"]));
  for (const tags of [
    [],
    ["web:v1", "docker.io/library/web:v1"],
    ["web:v1", ""],
    ["-x:v1"],
    ["app:bad tag"],
  ])
    assert.ok(!validTargets(tags));
});
test("Hide only generated release hashes and keep registry tags intact", () => {
  const tag = "team/web-20261228-012345abcdef:r12";
  assert.equal(displayTag(tag), "team/web · 20261228 · r12");
  assert.equal(displayTag("registry:5000/web:v2"), "registry:5000/web:v2");
  assert.equal(
    visibleImages([{ ...base, tags: [tag] }], "web · 20261228", null)[0]
      .tags[0],
    tag,
  );
});
