import { z } from "zod";
import type { SupabaseSettings } from "./supabase-store.js";

// This is the entire read-only statement. The worker never accepts SQL from an import report.
export const INVENTORY_SQL = `SELECT json_build_object(
  'postgres',current_setting('server_version_num')::integer / 10000,
  'schemas',coalesce((SELECT json_agg(nspname ORDER BY nspname)
    FROM pg_catalog.pg_namespace WHERE nspname NOT LIKE 'pg_%'
    AND nspname NOT IN ('information_schema','auth','storage','extensions','graphql','graphql_public',
      'realtime','supabase_functions','supabase_migrations','vault','pgbouncer','net','cron','_realtime')), '[]'),
  'extensions',(SELECT json_agg(extname ORDER BY extname) FROM pg_catalog.pg_extension),
  'tables',(SELECT count(*) FROM pg_catalog.pg_tables WHERE schemaname='public'),
  'users',(SELECT count(*) FROM auth.users),
  'buckets',(SELECT count(*) FROM storage.buckets),
  'objects',(SELECT count(*) FROM storage.objects)
) AS inventory;`;
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const names = z.array(z.string().regex(/^[A-Za-z0-9._$-]{1,63}$/)).max(256);
export const Inventory = z.strictObject({
  postgres: z.number().int().min(9).max(99),
  schemas: names,
  extensions: names,
  tables: count,
  users: count,
  buckets: count,
  objects: count,
});
export const ImportReportInput = z.strictObject({
  inventory: Inventory,
  functions: count,
  redirects: z
    .array(
      z
        .url()
        .max(512)
        .refine((value) => {
          const url = new URL(value);
          return (
            url.protocol === "https:" &&
            !url.search &&
            !url.hash &&
            !url.username &&
            !url.password &&
            !/[,\s*]/.test(value)
          );
        }),
    )
    .max(50),
  stage: z.enum(["before", "after"]),
});
export const DestinationInventory = Inventory.extend({ available: names });
export const DESTINATION_SQL = `SELECT (inventory::jsonb || jsonb_build_object('available',
  (SELECT json_agg(name) FROM pg_catalog.pg_available_extensions))) FROM (${INVENTORY_SQL.slice(0, -1)}) q;`;
export function compareInventory(
  input: z.infer<typeof ImportReportInput>,
  target: z.infer<typeof DestinationInventory>,
  settings: SupabaseSettings,
  functions: number,
  linked: boolean,
) {
  const { inventory: source, stage } = input;
  const blockers: string[] = [];
  if (linked) blockers.push("ALREADY_LINKED");
  if (source.postgres > target.postgres) blockers.push("NEWER_POSTGRES");
  if (
    stage === "before" &&
    (target.tables ||
      target.objects ||
      target.buckets ||
      target.users ||
      functions ||
      target.schemas.some((name) => !["public", "_analytics", "pgsodium", "pgsodium_masks"].includes(name)))
  )
    blockers.push("NOT_EMPTY");
  const unavailable = source.extensions.filter((name) => !target.available.includes(name));
  const extensions = source.extensions.filter((name) => !target.extensions.includes(name));
  const schemas = source.schemas.filter((name) => !target.schemas.includes(name));
  const redirects = input.redirects.filter(
    (url) => url !== settings.siteUrl && !settings.redirectUrls.includes(url),
  );
  if (unavailable.length) blockers.push("MISSING_EXTENSION");
  if (new Set([...settings.redirectUrls, ...redirects]).size > 20) blockers.push("REDIRECT_LIMIT");
  const counts = (["tables", "users", "buckets", "objects"] as const).map((key) => ({
    key,
    source: source[key],
    target: target[key],
  }));
  const totals = [
    ...counts,
    { key: "functions", source: input.functions, target: functions },
    { key: "redirects", source: input.redirects.length, target: input.redirects.length - redirects.length },
  ];
  if (stage === "after" && (extensions.length || schemas.length || totals.some((r) => r.target !== r.source)))
    blockers.push("INVENTORY_MISMATCH");
  return {
    stage,
    blockers,
    unavailable,
    extensions,
    schemas,
    totals,
    sourceVersion: source.postgres,
    targetVersion: target.postgres,
  };
}
