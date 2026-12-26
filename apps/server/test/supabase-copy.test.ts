import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync, rmSync, truncateSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { S3Client } from "@aws-sdk/client-s3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { Database } from "../src/lib/database.js";
import { SupabaseRuntime, SupabaseServiceError } from "../src/services/supabase-runtime.js";
import { encryptString, newId } from "../src/lib/security.js";
import { SupabaseStore } from "../src/services/supabase-store.js";
import { publicBackupAddresses, SupabaseBackupPolicy } from "../src/services/supabase-backup-policy.js";
import { SupabaseWorkspace } from "../src/services/supabase-workspace.js";
import { SupabaseWorker } from "../src/services/supabase-worker.js";

const MiB = 1024 ** 2;
const teardown: Array<() => void> = [];
afterEach(() => {
  vi.restoreAllMocks();
  while (teardown.length) teardown.pop()!();
});

function example(length = 100) {
  const root = mkdtempSync(join(tmpdir(), "shelter-copy-"));
  const config = loadConfig({
    NODE_ENV: "test",
    DATA_DIR: root,
    APP_SECRET: randomBytes(32).toString("hex"),
  });
  const db = new Database(config);
  teardown.push(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const store = new SupabaseStore(db),
    policy = new SupabaseBackupPolicy(config, db);
  const instanceId = newId("sb"),
    backupId = newId("sbb"),
    generation = newId("gen");
  const now = new Date().toISOString();
  store.create({
    id: instanceId,
    name: "Sample",
    version: "current",
    api_hostname: "db.example.invalid",
    studio_hostname: "studio.example.invalid",
    settings_json: "{}",
    encrypted_secrets: encryptString("{}", config.APP_SECRET),
    generation,
    status: "running",
    database_port: null,
    error: null,
    created_at: now,
    updated_at: now,
  });
  store.finish(store.claim()!);
  store.update(instanceId, { status: "running" });
  const data = Buffer.alloc(length, 70);
  const digest = createHash("sha256").update(data).digest("hex");
  const directory = join(root, "supabase-backups", instanceId);
  mkdirSync(directory, { recursive: true });
  const file = join(directory, backupId + ".enc");
  writeFileSync(file, data);
  store.addBackup({
    id: backupId,
    instance_id: instanceId,
    version: "current",
    generation,
    status: "ready",
    encrypted_secrets: "",
    size_bytes: length,
    sha256: digest,
    created_at: now,
  });
  const save = (bucket = "qa-storage") =>
    policy.set(instanceId, {
      enabled: false,
      hourUtc: 1,
      verifyWeekly: true,
      destination: "s3",
      s3: {
        endpoint: "https://storage.example.invalid",
        region: "eu-central-1",
        bucket,
        accessKeyId: randomBytes(12).toString("hex"),
        secretAccessKey: randomBytes(24).toString("hex"),
      },
    });
  const revision = save().storageRevision!;
  const upload = () => policy.upload(instanceId, backupId, digest, revision);
  const evidence = () => store.backupCheck(backupId);
  const worker = new SupabaseWorker(config, db, async () => ({ stdout: "", stderr: "", exitCode: 0 }));
  return {
    config,
    db,
    worker,
    instanceId,
    backupId,
    store,
    policy,
    file,
    save,
    revision,
    upload,
    evidence,
    digest,
  };
}

type Command = { constructor: { name: string }; input: { Body?: Uint8Array; ChecksumSHA256?: string } };
function destination(failure?: "part" | "head") {
  let length = 0;
  let checksum = "";
  const events: string[] = [];
  const digests: Buffer[] = [];
  const send = async (command: Command) => {
    const { name } = command.constructor;
    events.push(name);
    if (name === "PutObjectCommand" || name === "CreateMultipartUploadCommand") {
      length = 0;
      digests.length = 0;
    }
    if (name === "CreateMultipartUploadCommand") return { UploadId: "disposable" };
    if (name === "PutObjectCommand" || name === "UploadPartCommand") {
      const body = command.input.Body!;
      const digest = createHash("sha256").update(body).digest();
      checksum = digest.toString("base64");
      expect(command.input.ChecksumSHA256).toBe(checksum);
      length += body.byteLength;
      digests.push(digest);
      return { ETag: "part", ChecksumSHA256: failure === "part" ? "invalid" : checksum };
    }
    if (name === "CompleteMultipartUploadCommand") {
      checksum = createHash("sha256").update(Buffer.concat(digests)).digest("base64") + "-" + digests.length;
      return {};
    }
    if (name === "HeadObjectCommand")
      return { ContentLength: length, ChecksumSHA256: failure === "head" ? "invalid" : checksum };
    if (name === "AbortMultipartUploadCommand" || name === "DeleteObjectCommand") return {};
    throw new Error("Unexpected request");
  };
  vi.spyOn(S3Client.prototype, "send").mockImplementation(send as unknown as S3Client["send"]);
  return events;
}
describe("Storage DNS at connection time", () => {
  const ipv4 = { address: "93.184.216.34", family: 4 };
  const ipv6 = { address: "2606:4700:4700::1111", family: 6 };
  it("allows public hosts with either or both address families", () => {
    expect(publicBackupAddresses([ipv4])).toBe(true);
    expect(publicBackupAddresses([ipv6])).toBe(true);
    expect(publicBackupAddresses([ipv4, ipv6])).toBe(true);
  });
  it.each([
    "127.0.0.1",
    "0.0.0.0",
    "10.0.1.1",
    "100.65.0.1",
    "172.20.1.1",
    "192.168.0.1",
    "169.254.1.1",
    "192.0.2.1",
    "198.18.0.1",
    "224.100.0.1",
    "::1",
    "fc00::1",
    "fe80::1",
    "::ffff:7f00:1",
    "::ffff:93.184.216.34",
    "64:ff9b::a00:1",
    "2002:7f00:1::",
    "2001:db8::2",
    "3fff::1",
    "garbage",
  ])("rejects mixed answers containing %s", (address) => {
    expect(publicBackupAddresses([ipv4, { address, family: address.includes(":") ? 6 : 4 }, ipv6])).toBe(
      false,
    );
  });
  it("rejects empty or inconsistent answers", () => {
    expect(publicBackupAddresses([])).toBe(false);
    expect(publicBackupAddresses([{ ...ipv4, family: 6 }])).toBe(false);
  });
});
describe("Encrypted Supabase backup copies", () => {
  it("locks a policy edit to the reviewed schedule and storage without reacting to the next run time", () => {
    const { policy, instanceId, save, db } = example();
    const previous = policy.get(instanceId);
    const input = {
      policyRevision: previous.policyRevision,
      enabled: true,
      verifyWeekly: true,
      hourUtc: 9,
      destination: "local" as const,
    };
    const rotated = save();
    expect(rotated.policyRevision).not.toBe(previous.policyRevision);
    expect(() => policy.set(instanceId, input)).toThrow(
      expect.objectContaining({ code: "BACKUP_POLICY_CHANGED" }),
    );
    expect(policy.get(instanceId)).toEqual(rotated);
    const local = policy.set(instanceId, { ...input, policyRevision: rotated.policyRevision });
    db.sqlite
      .prepare("UPDATE supabase_backup_policies SET next_at=? WHERE instance_id=?")
      .run(new Date(0).toISOString(), instanceId);
    expect(policy.get(instanceId).policyRevision).toBe(local.policyRevision);
    const weekly = policy.set(instanceId, {
      ...input,
      verifyWeekly: false,
      policyRevision: local.policyRevision,
    });
    expect(weekly.policyRevision).not.toBe(local.policyRevision);
    expect(() => policy.set(instanceId, { ...input, policyRevision: local.policyRevision })).toThrow(
      expect.objectContaining({ code: "BACKUP_POLICY_CHANGED" }),
    );
    expect(policy.get(instanceId)).toEqual(weekly);
  });
  it("uses a separate disposable object to test the destination", async () => {
    const { policy, instanceId, evidence } = example();
    const events = destination();
    await policy.verifyDestination(instanceId);
    expect(events).toEqual(["PutObjectCommand", "HeadObjectCommand", "DeleteObjectCommand"]);
    expect(evidence()).toBeNull();
  });
  it.each([64, 33 * MiB])("verifies the entire local archive and remote bytes for %i bytes", async (size) => {
    const { upload, evidence } = example(size);
    const events = destination();
    await upload();
    expect(events).toEqual(
      size < MiB
        ? ["PutObjectCommand", "HeadObjectCommand"]
        : [
            "CreateMultipartUploadCommand",
            "UploadPartCommand",
            "UploadPartCommand",
            "CompleteMultipartUploadCommand",
            "HeadObjectCommand",
          ],
    );
    expect(evidence()).toMatchObject({ offsiteAt: expect.any(String), uploadError: null, restoredAt: null });
  });
  it("binds copy evidence to the exact storage and contents, preserving it on schedule edits", async () => {
    const { policy, instanceId, backupId, evidence, upload, revision, save, digest, db } = example();
    const events = destination();
    await upload();
    const { s3 } = policy.get(instanceId);
    expect(s3).toBeTruthy();
    const { hasSecret: _hasSecret, ...settings } = s3!;
    const change = policy.set(instanceId, {
      enabled: true,
      hourUtc: 2,
      verifyWeekly: false,
      destination: "s3",
      s3: settings,
    });
    expect(change.storageRevision).toBe(revision);
    expect(evidence()?.currentDestination).toBe(true);
    expect(Object.keys(evidence()!)).not.toContain("encrypted_destination");
    const replacement = save("changed");
    await expect(policy.verifyDestination(instanceId, revision)).rejects.toMatchObject({
      code: "BACKUP_DESTINATION_CHANGED",
    });
    expect(events).toHaveLength(2);
    expect(evidence()).toMatchObject({ offsiteAt: expect.any(String), currentDestination: false });
    await policy.upload(instanceId, backupId, digest, replacement.storageRevision);
    expect(evidence()?.currentDestination).toBe(true);
    db.sqlite.prepare("UPDATE supabase_backups SET sha256=? WHERE id=?").run("1".repeat(64), backupId);
    expect(evidence()?.currentDestination).toBe(false);
    db.sqlite.prepare("DELETE FROM supabase_backup_copies WHERE backup_id=?").run(backupId);
    db.sqlite.prepare("UPDATE supabase_backups SET sha256=? WHERE id=?").run(digest, backupId);
    expect(evidence()).toMatchObject({ offsiteAt: expect.any(String), currentDestination: false });
  });
  it.each(["missing", "symlink", "truncated", "replaced"])("does not copy a %s archive", async (failure) => {
    const { upload, evidence, file } = example();
    const events = destination();
    if (failure === "truncated") truncateSync(file, 40);
    if (failure === "replaced") writeFileSync(file, Buffer.alloc(100, 77));
    if (failure === "missing" || failure === "symlink") rmSync(file);
    if (failure === "symlink") {
      writeFileSync(file + ".other", Buffer.alloc(100, 70));
      symlinkSync(file + ".other", file);
    }
    await expect(upload()).rejects.toMatchObject({ code: "BACKUP_SOURCE_UNAVAILABLE" });
    expect(events).toEqual([]);
    expect(evidence()).toMatchObject({ uploadError: "BACKUP_SOURCE_UNAVAILABLE", offsiteAt: null });
  });
  it.each(["part", "source"] as const)(
    "aborts before completing a multipart object with an incorrect %s checksum",
    async (failure) => {
      const { file, upload, evidence } = example(33 * MiB);
      if (failure === "source") writeFileSync(file, Buffer.alloc(33 * MiB, 80));
      const events = destination(failure === "part" ? "part" : undefined);
      await expect(upload()).rejects.toMatchObject({
        code: failure === "part" ? "BACKUP_UPLOAD_FAILED" : "BACKUP_SOURCE_UNAVAILABLE",
      });
      expect(events).toEqual([
        "CreateMultipartUploadCommand",
        "UploadPartCommand",
        "AbortMultipartUploadCommand",
      ]);
      expect(evidence()?.offsiteAt).toBeNull();
    },
  );
  it("preserves restore evidence after a failed upload and clears only the upload error after retry", async () => {
    const { upload, evidence, db, backupId, digest, policy, instanceId } = example();
    const now = new Date().toISOString();
    db.sqlite
      .prepare("INSERT INTO supabase_backup_checks(backup_id,restored_at) VALUES (?,?)")
      .run(backupId, now);
    expect(policy.verificationDue(instanceId)).toBe(true);
    db.sqlite
      .prepare("INSERT INTO supabase_backup_evidence(backup_id,verified_sha) VALUES(?,?)")
      .run(backupId, digest);
    expect(policy.verificationDue(instanceId)).toBe(false);
    destination("head");
    await expect(upload()).rejects.toMatchObject({ code: "BACKUP_UPLOAD_FAILED" });
    expect(evidence()).toMatchObject({
      restoredAt: now,
      offsiteAt: null,
      uploadError: "BACKUP_UPLOAD_FAILED",
      restoreError: null,
    });
    expect(policy.verificationDue(instanceId)).toBe(false);
    vi.restoreAllMocks();
    destination();
    await upload();
    expect(evidence()).toMatchObject({
      offsiteAt: expect.any(String),
      restoredAt: now,
      uploadError: null,
      error: null,
    });
    db.sqlite.prepare("UPDATE supabase_backups SET version='older' WHERE id=?").run(backupId);
    expect(policy.verificationDue(instanceId)).toBe(true);
  });
  it.each(["before", "after"] as const)("refuses a changed destination %s submission", async (when) => {
    const { config, db, worker, instanceId, backupId, store, revision, save } = example();
    const events = destination();
    const queue = () =>
      new SupabaseWorkspace(config, db).enqueue(instanceId, "backup-upload", {
        backupId,
        storageRevision: revision,
      });
    if (when === "before") {
      save("new-storage");
      expect(queue).toThrow(expect.objectContaining({ code: "BACKUP_DESTINATION_CHANGED" }));
      expect(store.jobs(instanceId)).toHaveLength(1);
    } else {
      const task = queue();
      save("new-storage");
      expect(await worker.processNext()).toBe(true);
      expect(store.jobs(instanceId).find((j) => j.id === task.id)).toMatchObject({
        status: "failed",
        error: "BACKUP_DESTINATION_CHANGED",
      });
    }
    expect(store.get(instanceId).status).toBe("running");
    expect(events).toEqual([]);
  });
  it("after a restart only finishes the external copy when the database has resumed", async () => {
    const { db, store, instanceId, policy, worker, backupId, evidence, file } = example();
    const job = store.enqueue(instanceId, "backup");
    const expected = job.id.replace(/^sbj_/, "sbb_");
    db.sqlite.prepare("UPDATE supabase_backups SET id=? WHERE id=?").run(expected, backupId);
    const { renameSync } = await import("node:fs");
    renameSync(file, file.replace(backupId, expected));
    const stop = vi.spyOn(SupabaseRuntime.prototype, "stop").mockResolvedValue();
    const start = vi.spyOn(SupabaseRuntime.prototype, "start").mockResolvedValue(5432);
    const events = destination();
    store.claim();
    store.recover();
    expect(store.backupIntent(job.id)).toBe(policy.reviewDestination(instanceId).storageRevision);
    expect(await worker.processNext()).toBe(true);
    expect(events).toEqual(["PutObjectCommand", "HeadObjectCommand"]);
    expect(store.backupCheck(expected)?.currentDestination).toBe(true);
    expect(evidence()).toBeNull();
    expect(stop).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(store.jobs(instanceId).find((j) => j.id === job.id)?.status).toBe("ready");
  });
  it.each(["budget", "stop", "snapshot"] as const)(
    "closes an interrupted %s step and returns the instance to service",
    async (step) => {
      const { db, store, instanceId, worker, backupId } = example();
      const job = store.enqueue(instanceId, "backup");
      const id = job.id.replace(/^sbj_/, "sbb_");
      const events = destination();
      vi.spyOn(SupabaseRuntime.prototype, "checkDataVolumes").mockResolvedValue(new Set());
      const budget = vi.spyOn(SupabaseRuntime.prototype, "diskBudget").mockResolvedValue();
      const stop = vi.spyOn(SupabaseRuntime.prototype, "stop").mockResolvedValue();
      const snapshot = vi.spyOn(SupabaseRuntime.prototype, "snapshot").mockResolvedValue();
      const restart = vi.spyOn(SupabaseRuntime.prototype, "start").mockResolvedValue(5432);
      if (step === "budget")
        budget
          .mockResolvedValueOnce()
          .mockRejectedValueOnce(new SupabaseServiceError("SUPABASE_DISK_REQUIRED"));
      if (step === "stop") stop.mockRejectedValueOnce(new Error("stop unavailable"));
      if (step === "snapshot") snapshot.mockRejectedValueOnce(new Error("snapshot unavailable"));
      expect(await worker.processNext()).toBe(true);
      expect(store.backups(instanceId).find((b) => b.id === id)).toMatchObject({
        status: "failed",
        sha256: null,
      });
      expect(store.backups(instanceId).find((b) => b.id === backupId)?.status).toBe("ready");
      expect(store.jobs(instanceId).find((j) => j.id === job.id)).toMatchObject({
        status: "failed",
        error: step === "budget" ? "SUPABASE_DISK_REQUIRED" : "BACKUP_CREATE_FAILED",
      });
      expect(stop).toHaveBeenCalledTimes(step === "budget" ? 0 : 1);
      expect(snapshot).toHaveBeenCalledTimes(step === "snapshot" ? 1 : 0);
      expect(restart).toHaveBeenCalledOnce();
      expect(store.get(instanceId).status).toBe("running");
      expect(
        db.sqlite
          .prepare("SELECT count(*) FROM supabase_maintenance WHERE finished_at IS NULL")
          .pluck()
          .get(),
      ).toBe(0);
      expect(store.maintenanceEstimate(instanceId)).toBeNull();
      expect(store.hasActiveJob(instanceId)).toBe(false);
      expect(events).toHaveLength(0);
    },
  );
  it.each([false, true])(
    "retries the same local snapshot and yields to another accepted job (%s)",
    async (otherJob) => {
      const { db, store, instanceId, worker, backupId } = example();
      const job = store.enqueue(instanceId, "backup");
      const id = job.id.replace(/^sbj_/, "sbb_");
      store.claim();
      store.addBackup({
        ...store.backups(instanceId).find((b) => b.id === backupId)!,
        id,
        status: "creating",
        sha256: null,
        size_bytes: null,
      });
      store.recover();
      expect(store.backups(instanceId).find((b) => b.id === id)?.status).toBe("failed");
      const events = destination();
      vi.spyOn(SupabaseRuntime.prototype, "checkDataVolumes").mockResolvedValue(new Set());
      vi.spyOn(SupabaseRuntime.prototype, "diskBudget").mockResolvedValue();
      vi.spyOn(SupabaseRuntime.prototype, "stop").mockResolvedValue();
      let seenStatus;
      vi.spyOn(SupabaseRuntime.prototype, "snapshot").mockImplementation(async (_instance, file) => {
        seenStatus = store.backups(instanceId).find((b) => b.id === id)?.status;
        writeFileSync(file, Buffer.alloc(500, 1));
        db.sqlite
          .prepare("UPDATE supabase_maintenance SET started_at=started_at-5000 WHERE job_id=?")
          .run(job.id);
      });
      vi.spyOn(SupabaseRuntime.prototype, "start").mockResolvedValue(5432);
      if (otherJob) {
        const finish = SupabaseStore.prototype.finish;
        vi.spyOn(SupabaseStore.prototype, "finish").mockImplementationOnce(function (
          this: SupabaseStore,
          completed,
          error,
        ) {
          finish.call(this, completed, error);
          store.enqueue(instanceId, "stop");
        });
      }
      expect(await worker.processNext()).toBe(true);
      expect(seenStatus).toBe("creating");
      expect(store.backups(instanceId).find((b) => b.id === id)?.status).toBe("ready");
      expect(store.jobs(instanceId).find((j) => j.id === job.id)?.status).toBe("ready");
      expect(store.get(instanceId).status).toBe("running");
      expect(store.maintenanceEstimate(instanceId)?.pauseSeconds).toBeGreaterThanOrEqual(5);
      expect(events).toEqual(["PutObjectCommand", "HeadObjectCommand"]);
      const pending = store.jobs(instanceId).filter((j) => j.status === "queued");
      expect(pending).toHaveLength(1);
      if (otherJob) expect(pending[0]?.action).toBe("stop");
      else expect(store.operationSummary(pending[0]!.id)?.kind).toBe("backup-verify");
    },
  );
  it("rejects a policy change before pausing a cold backup", async () => {
    const { store, instanceId, save, worker } = example();
    const job = store.enqueue(instanceId, "backup");
    save("different-storage");
    const stop = vi.spyOn(SupabaseRuntime.prototype, "stop").mockResolvedValue();
    vi.spyOn(SupabaseRuntime.prototype, "checkDataVolumes").mockResolvedValue(new Set());
    vi.spyOn(SupabaseRuntime.prototype, "diskBudget").mockResolvedValue();
    expect(await worker.processNext()).toBe(true);
    expect(store.jobs(instanceId).find((j) => j.id === job.id)?.error).toBe("BACKUP_DESTINATION_CHANGED");
    expect(store.get(instanceId).status).toBe("running");
    expect(stop).not.toHaveBeenCalled();
  });
  it("can resume a reviewed copy job without stopping the database", async () => {
    const { config, db, worker, instanceId, backupId, store, evidence, revision } = example();
    const events = destination();
    const task = new SupabaseWorkspace(config, db).enqueue(instanceId, "backup-upload", {
      backupId,
      storageRevision: revision,
    });
    store.claim();
    store.recover();
    expect(await worker.processNext()).toBe(true);
    expect(store.jobs(instanceId).find((j) => j.id === task.id)).toMatchObject({
      status: "ready",
      error: null,
    });
    expect(store.get(instanceId).status).toBe("running");
    expect(events).toEqual(["PutObjectCommand", "HeadObjectCommand"]);
    expect(evidence()?.offsiteAt).toBeTruthy();
  });
});
