import fs from "node:fs";
import path from "node:path";
import https from "node:https";
import dns from "node:dns";
import net from "node:net";
import { createHash, randomBytes } from "node:crypto";
import {
  S3Client,
  PutObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
  CreateMultipartUploadCommand,
  UploadPartCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand,
} from "@aws-sdk/client-s3";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import type { Database } from "../lib/database.js";
import { decryptString, encryptString } from "../lib/security.js";
import { conflict } from "../lib/errors.js";
import { backupStorageRevision } from "./supabase-backup.js";
import { SupabaseStore } from "./supabase-store.js";

export const BackupPolicyInput = z
  .object({
    policyRevision: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    enabled: z.boolean(),
    verifyWeekly: z.boolean().default(false),
    hourUtc: z.number().int().min(0).max(23),
    destination: z.enum(["local", "s3"]),
    s3: z
      .object({
        endpoint: z
          .url()
          .max(2048)
          .refine((value) => {
            const u = new URL(value);
            return (
              u.protocol === "https:" &&
              !net.isIP(u.hostname.replace(/^\[|\]$/g, "")) &&
              u.hostname !== "localhost" &&
              !u.hostname.endsWith(".localhost") &&
              !u.username &&
              !u.password &&
              !u.search &&
              !u.hash &&
              u.pathname === "/"
            );
          }),
        region: z.string().regex(/^[a-z0-9-]{1,64}$/),
        bucket: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/),
        accessKeyId: z.string().min(1).max(256),
        secretAccessKey: z.string().min(1).max(1024).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
type PolicyRow = {
  instance_id: string;
  enabled: number;
  hour_utc: number;
  next_at: string | null;
  encrypted_destination: string | null;
};
type Destination = {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
};
// Keep the address families separate. Node also matches plain IPv4 against
// mapped IPv6 subnets, so blocking ::ffff:0:0/96 in the same list blocks all IPv4.
const restrictedV4 = new net.BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["100.64.0.0", 10],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  restrictedV4.addSubnet(network, prefix, "ipv4");
const globalV6 = new net.BlockList(),
  restrictedV6 = new net.BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
for (const [network, prefix] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const)
  restrictedV6.addSubnet(network, prefix, "ipv6");

export function publicBackupAddresses(addresses: dns.LookupAddress[]) {
  return (
    addresses.length > 0 &&
    addresses.every(({ address, family }) => {
      if (net.isIP(address) !== family || address.includes("%")) return false;
      return family === 4
        ? !restrictedV4.check(address, "ipv4")
        : family === 6 && globalV6.check(address, "ipv6") && !restrictedV6.check(address, "ipv6");
    })
  );
}
function agent() {
  // Pin DNS resolution to public addresses for every connection, including retries.
  return new https.Agent({
    lookup: (hostname, options, callback) => {
      dns.lookup(hostname, { all: true }, (error, addresses) => {
        if (error) return callback(error, "", 4);
        if (!publicBackupAddresses(addresses))
          return callback(new Error("Private backup destination is not allowed"), "", 4);
        if (options.all) callback(null, addresses);
        else callback(null, addresses[0]!.address, addresses[0]!.family);
      });
    },
  });
}
function nextAt(hour: number, now = new Date()) {
  const next = new Date(now);
  next.setUTCHours(hour, 0, 0, 0);
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString();
}
export class SupabaseBackupError extends Error {
  constructor(
    readonly code:
      | "BACKUP_SOURCE_UNAVAILABLE"
      | "BACKUP_UPLOAD_FAILED"
      | "BACKUP_DESTINATION_CHANGED"
      | "BACKUP_DESTINATION_REQUIRED",
  ) {
    super(code);
  }
}

function storageReview(target: Destination, encrypted: string) {
  return {
    storageTarget: new URL(target.endpoint).host + "/" + target.bucket,
    storageRevision: backupStorageRevision(encrypted),
  };
}
export class SupabaseBackupPolicy {
  constructor(
    private readonly config: AppConfig,
    private readonly db: Database,
  ) {}
  private row(id: string) {
    return this.db.sqlite.prepare("SELECT * FROM supabase_backup_policies WHERE instance_id=?").get(id) as
      | PolicyRow
      | undefined;
  }
  private destination(row: PolicyRow | undefined): Destination | null {
    return row?.encrypted_destination
      ? (JSON.parse(decryptString(row.encrypted_destination, this.config.APP_SECRET)) as Destination)
      : null;
  }
  reviewDestination(id: string) {
    const row = this.row(id);
    const target = this.destination(row);
    if (!target || !row?.encrypted_destination)
      throw conflict("Configure external storage first", "BACKUP_DESTINATION_REQUIRED");
    return storageReview(target, row.encrypted_destination);
  }
  recordMissedWindow(id: string, start: number) {
    if (!Number.isFinite(start)) return;
    const key = "supabase.backup.missed." + id;
    const last = this.db.getSetting(key);
    if (!last || Date.parse(last) < start) this.db.setSetting(key, new Date(start).toISOString());
  }
  missedWindow(id: string) {
    const missed = this.db.getSetting("supabase.backup.missed." + id);
    if (!missed) return null;
    const recovered = this.db.sqlite.prepare(
      "SELECT 1 FROM supabase_backups WHERE instance_id=? AND status='ready' AND created_at>=? LIMIT 1",
    ).get(id, missed);
    return recovered ? null : missed;
  }
  scheduleStatus(id: string) {
    const row = this.db.sqlite.prepare("SELECT next_at FROM supabase_backup_policies WHERE enabled=1 AND instance_id=?")
      .get(id) as { next_at: string | null } | undefined;
    const missedAt = this.missedWindow(id);
    return row || missedAt ? { nextAt: row?.next_at ?? null, missedAt } : null;
  }
  get(id: string) {
    const row = this.row(id),
      s3 = this.destination(row);
    const settings = {
      enabled: Boolean(row?.enabled),
      verifyWeekly: this.db.getSetting(`supabase.backup.verify.${id}`) === "weekly",
      hourUtc: row?.hour_utc ?? 3,
    };
    // A scheduled run advances next_at without changing the operator's settings.
    const policyRevision = createHash("sha256")
      .update(JSON.stringify([id, settings, row?.encrypted_destination ?? null]))
      .digest("hex");
    return {
      ...settings,
      policyRevision,
      nextAt: row?.next_at ?? null,
      missedAt: this.missedWindow(id),
      destination: s3 ? ("s3" as const) : ("local" as const),
      ...(s3 && row?.encrypted_destination ? storageReview(s3, row.encrypted_destination) : {}),
      s3: s3
        ? {
            endpoint: s3.endpoint,
            region: s3.region,
            bucket: s3.bucket,
            accessKeyId: s3.accessKeyId,
            hasSecret: true,
          }
        : null,
    };
  }
  set(id: string, input: z.infer<typeof BackupPolicyInput>) {
    return this.db.sqlite
      .transaction(() => {
        new SupabaseStore(this.db).get(id);
        if (input.policyRevision && input.policyRevision !== this.get(id).policyRevision)
          throw conflict("Review the current backup settings", "BACKUP_POLICY_CHANGED");
        return this.save(id, input);
      })
      .immediate();
  }
  private save(id: string, input: z.infer<typeof BackupPolicyInput>) {
    let encrypted: string | null = null;
    if (input.destination === "s3") {
      if (!input.s3) throw conflict("Configure S3 first", "BACKUP_DESTINATION_REQUIRED");
      const row = this.row(id),
        prior = this.destination(row);
      const secret =
        input.s3.secretAccessKey ??
        (prior?.endpoint === input.s3.endpoint && prior.accessKeyId === input.s3.accessKeyId
          ? prior.secretAccessKey
          : undefined);
      if (!secret) throw conflict("Enter the S3 secret", "BACKUP_DESTINATION_REQUIRED");
      const destination: Destination = { ...input.s3, secretAccessKey: secret };
      // A schedule-only edit must not change the identity of the destination.
      encrypted =
        row?.encrypted_destination &&
        prior &&
        prior.endpoint === destination.endpoint &&
        prior.bucket === destination.bucket &&
        prior.region === destination.region &&
        prior.accessKeyId === destination.accessKeyId &&
        prior.secretAccessKey === secret
          ? row.encrypted_destination
          : encryptString(JSON.stringify(destination), this.config.APP_SECRET);
    }
    this.db.sqlite
      .prepare(
        "INSERT INTO supabase_backup_policies(instance_id,enabled,hour_utc,next_at,encrypted_destination,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(instance_id) DO UPDATE SET enabled=excluded.enabled,hour_utc=excluded.hour_utc,next_at=excluded.next_at,encrypted_destination=excluded.encrypted_destination,updated_at=excluded.updated_at",
      )
      .run(
        id,
        input.enabled ? 1 : 0,
        input.hourUtc,
        input.enabled ? nextAt(input.hourUtc) : null,
        encrypted,
        new Date().toISOString(),
      );
    this.db.setSetting(`supabase.backup.verify.${id}`, input.verifyWeekly ? "weekly" : "manual");
    return this.get(id);
  }
  verificationDue(id: string) {
    if (this.db.getSetting(`supabase.backup.verify.${id}`) !== "weekly") return false;
    const row = this.db.sqlite
      .prepare(
        `SELECT max(c.restored_at) AS checked FROM supabase_backup_checks c
         JOIN supabase_backups b ON b.id=c.backup_id
         JOIN supabase_instances i ON i.id=b.instance_id AND i.version=b.version
         JOIN supabase_backup_evidence e ON e.backup_id=b.id AND e.verified_sha=b.sha256
         WHERE b.instance_id=? AND b.status='ready' AND e.restore_error IS NULL`,
      )
      .get(id) as { checked: string | null };
    return !row.checked || Date.now() - new Date(row.checked).getTime() >= 7 * 24 * 60 * 60 * 1000;
  }
  schedule(now = new Date()) {
    const store = new SupabaseStore(this.db);
    const due = this.db.sqlite
      .prepare("SELECT * FROM supabase_backup_policies WHERE enabled=1 AND next_at<=?")
      .all(now.toISOString()) as PolicyRow[];
    for (const row of due) {
      // A missed maintenance window must not interrupt a site at the
      // next boot or a busy worker's next opportunity during the day.
      const window = Date.parse(row.next_at!);
      if (
        !Number.isFinite(window) ||
        now.getTime() >= window + 3600_000 ||
        now.getUTCHours() !== row.hour_utc
      ) {
        this.db.sqlite.transaction(() => {
          const advanced = this.db.sqlite
            .prepare("UPDATE supabase_backup_policies SET next_at=? WHERE instance_id=? AND enabled=1 AND next_at=?")
            .run(nextAt(row.hour_utc, now), row.instance_id, row.next_at);
          if (advanced.changes) this.recordMissedWindow(row.instance_id, window);
        }).immediate();
        continue;
      }
      const instance = store.get(row.instance_id);
      if (
        !["running", "stopped"].includes(instance.status) ||
        store.jobs(instance.id).some((j) => ["queued", "running"].includes(j.status))
      )
        continue;
      this.db.sqlite
        .transaction(() => {
          const advanced = this.db.sqlite
            .prepare(
              "UPDATE supabase_backup_policies SET next_at=? WHERE instance_id=? AND enabled=1 AND next_at=?",
            )
            .run(nextAt(row.hour_utc, now), instance.id, row.next_at);
          if (!advanced.changes) return;
          const job = store.enqueue(instance.id, "backup");
          this.db.sqlite
            .prepare("INSERT INTO supabase_schedule_windows(job_id,ends_at) VALUES(?,?)")
            .run(job.id, window + 3600_000);
        })
        .immediate();
    }
  }
  private client(target: Destination) {
    return new S3Client({
      endpoint: target.endpoint,
      region: target.region,
      forcePathStyle: true,
      credentials: {
        accessKeyId: target.accessKeyId,
        secretAccessKey: target.secretAccessKey,
      },
      maxAttempts: 2,
      requestHandler: {
        httpsAgent: agent(),
        connectionTimeout: 10_000,
        requestTimeout: 300_000,
      },
    });
  }
  private checkedDestination(id: string, expected?: string) {
    const row = this.row(id);
    const revision = row?.encrypted_destination ? backupStorageRevision(row.encrypted_destination) : null;
    if (expected && revision !== expected) throw new SupabaseBackupError("BACKUP_DESTINATION_CHANGED");
    const target = this.destination(row);
    return target && revision ? { target, revision } : null;
  }
  async verifyDestination(id: string, expectedDestination?: string) {
    const destination = this.checkedDestination(id, expectedDestination);
    if (!destination) throw new SupabaseBackupError("BACKUP_DESTINATION_REQUIRED");
    const { target } = destination;
    const client = this.client(target),
      Key = `shelter/${id}/.connection-check-${randomBytes(12).toString("hex")}`,
      Body = randomBytes(64),
      ChecksumSHA256 = createHash("sha256").update(Body).digest("base64");
    try {
      await client.send(
        new PutObjectCommand({
          Bucket: target.bucket,
          Key,
          Body,
          ChecksumSHA256,
        }),
      );
      const head = await client.send(
        new HeadObjectCommand({
          Bucket: target.bucket,
          Key,
          ChecksumMode: "ENABLED",
        }),
      );
      if (head.ContentLength !== Body.length || head.ChecksumSHA256 !== ChecksumSHA256)
        throw new Error("BACKUP_DESTINATION_CHECKSUM");
    } finally {
      try {
        await client.send(new DeleteObjectCommand({ Bucket: target.bucket, Key }));
      } finally {
        client.destroy();
      }
    }
  }
  async upload(id: string, backupId: string, sha256: string, expectedDestination?: string) {
    const destination = this.checkedDestination(id, expectedDestination);
    if (!destination) return;
    const { target, revision } = destination;
    if (
      !/^sb_[0-9a-f]{32}$/.test(id) ||
      !/^sbb_[0-9a-f]{32}$/.test(backupId) ||
      !/^[a-f0-9]{64}$/.test(sha256)
    )
      throw new SupabaseBackupError("BACKUP_SOURCE_UNAVAILABLE");
    const archive = this.db.sqlite
      .prepare(
        "SELECT size_bytes FROM supabase_backups WHERE instance_id=? AND id=? AND sha256=? AND status='ready'",
      )
      .get(id, backupId, sha256) as { size_bytes: number | null } | undefined;
    if (!archive) throw new SupabaseBackupError("BACKUP_SOURCE_UNAVAILABLE");
    const root = path.join(this.config.DATA_DIR, "supabase-backups");
    const directory = path.join(root, id);
    const file = path.join(directory, `${backupId}.enc`);
    const client = this.client(target),
      Key = `shelter/${id}/${backupId}.enc`,
      ChecksumSHA256 = Buffer.from(sha256, "hex").toString("base64");
    let handle: fs.promises.FileHandle | undefined;
    let readingSource = true;
    try {
      if (!fs.lstatSync(root).isDirectory() || !fs.lstatSync(directory).isDirectory())
        throw new SupabaseBackupError("BACKUP_SOURCE_UNAVAILABLE");
      const input = await fs.promises.open(
        file,
        fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
      );
      handle = input;
      const stat = await input.stat();
      const size = stat.size;
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        !size ||
        (archive.size_bytes != null && archive.size_bytes !== size)
      )
        throw new SupabaseBackupError("BACKUP_SOURCE_UNAVAILABLE");
      const source = createHash("sha256");
      const readChunk = async (offset: number, length: number) => {
        readingSource = true;
        const buffer = Buffer.alloc(length);
        let read = 0;
        while (read < length) {
          const result = await input.read(buffer, read, length - read, offset + read);
          if (!result.bytesRead) throw new SupabaseBackupError("BACKUP_SOURCE_UNAVAILABLE");
          read += result.bytesRead;
        }
        source.update(buffer);
        if (
          offset + length === size &&
          (source.digest("hex") !== sha256 || (await input.stat()).size !== size)
        )
          throw new SupabaseBackupError("BACKUP_SOURCE_UNAVAILABLE");
        readingSource = false;
        return buffer;
      };
      let expectedChecksum = ChecksumSHA256;
      if (size <= 32 * 1024 ** 2) {
        await client.send(
          new PutObjectCommand({
            Bucket: target.bucket,
            Key,
            Body: await readChunk(0, size),
            ContentLength: size,
            ChecksumSHA256,
          }),
        );
      } else {
        readingSource = false;
        const created = await client.send(
          new CreateMultipartUploadCommand({
            Bucket: target.bucket,
            Key,
            ChecksumAlgorithm: "SHA256",
            ChecksumType: "COMPOSITE",
          }),
        );
        if (!created.UploadId) throw new Error("Multipart upload was not created");
        const UploadId = created.UploadId,
          parts: {
            PartNumber: number;
            ETag: string;
            ChecksumSHA256: string;
          }[] = [],
          hashes: Buffer[] = [];
        let completed = false;
        try {
          // Bounded sequential parts avoid buffering large backups or saturating the VPS.
          const partSize = Math.max(32 * 1024 ** 2, Math.ceil(size / 9999));
          for (let offset = 0, part = 1; offset < size; offset += partSize, part++) {
            const buffer = await readChunk(offset, Math.min(partSize, size - offset));
            const hash = createHash("sha256").update(buffer).digest();
            hashes.push(hash);
            const checksum = hash.toString("base64");
            const sent = await client.send(
              new UploadPartCommand({
                Bucket: target.bucket,
                Key,
                UploadId,
                PartNumber: part,
                Body: buffer,
                ContentLength: buffer.length,
                ChecksumSHA256: checksum,
              }),
            );
            if (!sent.ETag || sent.ChecksumSHA256 !== checksum) throw new Error("Part checksum mismatch");
            parts.push({
              PartNumber: part,
              ETag: sent.ETag,
              ChecksumSHA256: checksum,
            });
          }
          expectedChecksum = `${createHash("sha256").update(Buffer.concat(hashes)).digest("base64")}-${parts.length}`;
          await client.send(
            new CompleteMultipartUploadCommand({
              Bucket: target.bucket,
              Key,
              UploadId,
              MultipartUpload: { Parts: parts },
              ChecksumType: "COMPOSITE",
            }),
          );
          completed = true;
        } finally {
          if (!completed)
            await client.send(
              new AbortMultipartUploadCommand({
                Bucket: target.bucket,
                Key,
                UploadId,
              }),
            );
        }
      }
      const head = await client.send(
        new HeadObjectCommand({
          Bucket: target.bucket,
          Key,
          ChecksumMode: "ENABLED",
        }),
      );
      if (head.ContentLength !== size || head.ChecksumSHA256 !== expectedChecksum)
        throw new Error("BACKUP_DESTINATION_CHECKSUM");
      this.db.sqlite.transaction(() => {
        this.db.sqlite
          .prepare(
            "INSERT INTO supabase_backup_checks(backup_id,offsite_at) VALUES(?,?) ON CONFLICT(backup_id) DO UPDATE SET offsite_at=excluded.offsite_at,error=CASE WHEN error='BACKUP_UPLOAD_FAILED' THEN NULL ELSE error END",
          )
          .run(backupId, new Date().toISOString());
        this.db.sqlite
          .prepare(
            `INSERT INTO supabase_backup_copies(backup_id,storage_revision,sha256) VALUES(?,?,?)
           ON CONFLICT(backup_id) DO UPDATE SET storage_revision=excluded.storage_revision,sha256=excluded.sha256`,
          )
          .run(backupId, revision, sha256);
        this.db.sqlite
          .prepare("UPDATE supabase_backup_evidence SET upload_error=NULL WHERE backup_id=?")
          .run(backupId);
      })();
    } catch {
      const code = readingSource ? "BACKUP_SOURCE_UNAVAILABLE" : "BACKUP_UPLOAD_FAILED";
      this.db.sqlite.transaction(() => {
        this.db.sqlite
          .prepare(
            "INSERT INTO supabase_backup_checks(backup_id,error) VALUES(?,'BACKUP_UPLOAD_FAILED') ON CONFLICT(backup_id) DO UPDATE SET error=excluded.error",
          )
          .run(backupId);
        this.db.sqlite
          .prepare(
            "INSERT INTO supabase_backup_evidence(backup_id,upload_error) VALUES(?,?) ON CONFLICT(backup_id) DO UPDATE SET upload_error=excluded.upload_error",
          )
          .run(backupId, code);
      })();
      throw new SupabaseBackupError(code);
    } finally {
      client.destroy();
      await handle?.close();
    }
  }
}
