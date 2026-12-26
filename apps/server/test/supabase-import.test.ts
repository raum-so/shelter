import { it, expect } from "vitest";
import { ImportReportInput, compareInventory, DESTINATION_SQL } from "../src/services/supabase-import.js";
const inventory = {
  postgres: 17,
  schemas: ["public"],
  extensions: ["vector"],
  tables: 1,
  users: 1,
  buckets: 1,
  objects: 3,
};
const source = { stage: "before" as const, inventory, functions: 1, redirects: ["https://app.example.org"] };
const destination = { ...inventory, available: ["vector"] };
const settings = { siteUrl: source.redirects[0]!, redirectUrls: [] };
it("separates destination readiness from a post-copy check", () => {
  expect(compareInventory(source, destination, settings, 1, false).blockers).toContain("NOT_EMPTY");
  expect(compareInventory({ ...source, stage: "after" }, destination, settings, 1, false).blockers).toEqual(
    [],
  );
  expect(
    compareInventory({ ...source, stage: "after" }, { ...destination, objects: 2 }, settings, 0, true)
      .blockers,
  ).toEqual(["ALREADY_LINKED", "INVENTORY_MISMATCH"]);
});
it("blocks an unsupported downgrade and unavailable extensions", () => {
  const result = compareInventory(
    source,
    { ...destination, postgres: 15, available: [], tables: 0, users: 0, objects: 0, buckets: 0 },
    settings,
    0,
    false,
  );
  expect(result.blockers).toEqual(["NEWER_POSTGRES", "MISSING_EXTENSION"]);
  expect(result.unavailable).toEqual(["vector"]);
});
it("only accepts an inventory without credentials or raw SQL", () => {
  expect(ImportReportInput.safeParse(source).success).toBe(true);
  for (const item of [
    { sql: "select 1" },
    { inventory: { ...inventory, source: "db" } },
    { redirects: ["https://example.org?code=value"] },
    { inventory: { ...inventory, extensions: ["bad;"] } },
    { functions: -1 },
  ]) {
    expect(ImportReportInput.safeParse({ ...source, ...item }).success).toBe(false);
  }
  expect(DESTINATION_SQL).not.toContain("example.org");
});
