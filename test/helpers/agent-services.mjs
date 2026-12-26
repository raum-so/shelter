import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { SupabaseBackupPolicy } from "../../apps/server/dist/services/supabase-backup-policy.js";
import { encryptString, newId } from "../../apps/server/dist/lib/security.js";
import { SupabaseConnections } from "../../apps/server/dist/services/supabase-connections.js";
import { SupabaseStore } from "../../apps/server/dist/services/supabase-store.js";
import { createSupabaseSecrets } from "../../apps/server/dist/services/supabase-template.js";
import { sample } from "../../apps/server/test/fixtures/server-sample.ts";

// The native client exercises authorization, durable plans and app settings.
// Runtime, deployment and catalog results are local fixtures. Never download
// model files or contact a provider from a Codex plugin installation test.
export async function checkCodexServices(t, config, db, projectId, invoke, discover, setGrant, decide) {
  const store = new SupabaseStore(db);
  const links = new SupabaseConnections(config, db);
  const instanceId = newId("sb");
  const now = new Date().toISOString();
  const siteUrl = "https://app.example.org";
  store.create({
    id: instanceId,
    name: "User database",
    status: "queued",
    version: "test",
    api_hostname: "api.example.org",
    studio_hostname: "studio.example.org",
    settings_json: JSON.stringify({ siteUrl, redirectUrls: [] }),
    encrypted_secrets: encryptString(JSON.stringify(createSupabaseSecrets()), config.APP_SECRET),
    generation: newId("gen"),
    database_port: null,
    error: null,
    created_at: now,
    updated_at: now,
  });
  store.finish(store.claim());
  store.update(instanceId, { status: "running" });
  await invoke("disconnect");
  setGrant({
    projectIds: [projectId],
    instanceIds: [instanceId],
    permissions: [
      "agent:deploy",
      "agent:environment",
      "agent:supabase",
      "agent:backup-copy",
      "agent:model-read",
      "agent:model-provision",
    ],
  });
  await invoke("connect");
  await discover((tools) => {
    for (const name of [
      "publish_with_supabase",
      "copy_supabase_backup",
      "test_supabase_connection",
      "inspect_model",
      "create_model",
      "list_models",
    ])
      assert.ok(tools["shelter_" + name], name);
    for (const name of [
      "cancel_deployment",
      "restore_supabase",
      "test_model",
      "connect_model",
      "delete_model",
    ])
      assert.equal(tools["shelter_" + name], undefined, name);
  });
  assert.deepEqual(
    (await invoke("list_supabase")).instances.map((i) => i.id),
    [instanceId],
  );
  const connection = { projectId, instanceId, siteUrl };
  decide(false);
  await invoke("publish_with_supabase", connection, "NOT_CONFIRMED");
  assert.ok(!links.get(projectId));
  decide(true);
  const delivery = await invoke("publish_with_supabase", connection);
  assert.equal(delivery.state, "accepted");
  const plan = { planId: delivery.id };
  assert.equal((await invoke("get_action", plan)).progress.phase, "deploying");
  const deploymentId = links.get(projectId).delivery.deploymentId;
  db.updateDeployment(deploymentId, { status: "ready", runtime_container: "fixture" });
  db.updateProject(projectId, { active_deployment_id: deploymentId });
  links.reconcile();
  assert.equal((await invoke("get_action", plan)).progress.phase, "checking");
  const job = store.claim();
  links.recordCheck(projectId, deploymentId, true, links.checkRevision(instanceId, projectId));
  store.finish(job);
  links.reconcile();
  assert.equal((await invoke("wait_for_action", plan)).progress.phase, "verified");

  const backupId = newId("sbb");
  store.addBackup({
    id: backupId, instance_id:instanceId, version:"test",generation:store.get(instanceId).generation,
    status:"ready",encrypted_secrets:"",size_bytes:64,sha256:"a".repeat(64),created_at:now,
  });
  new SupabaseBackupPolicy(config,db).set(instanceId,{
    enabled:false, verifyWeekly:false,hourUtc:1,destination:"s3",
    s3:{endpoint:"https://storage.example.invalid",bucket:"example-archive",region:"eu-central-1",
      accessKeyId:randomBytes(12).toString("hex"),secretAccessKey:randomBytes(24).toString("hex")},
  });
  decide(false);
  await invoke("copy_supabase_backup",{instanceId,backupId},"NOT_CONFIRMED");
  assert.equal(store.claim(),undefined);
  decide(true);
  const external = await invoke("copy_supabase_backup",{instanceId,backupId});
  assert.equal(external.state,"accepted");
  const pendingCopy=store.claim();
  assert.equal(pendingCopy.id,external.result.jobId);
  // Complete the test receipt without sending an object outside this test.
  store.finish(pendingCopy,"BACKUP_UPLOAD_FAILED");
  const copyResult=await invoke("wait_for_action",{planId:external.id});
  assert.equal(copyResult.progress.phase,"failed");
  assert.equal(copyResult.progress.errorCode,"BACKUP_UPLOAD_FAILED");

  const repository = "example/light-model";
  const size = 390_000_000;
  const base = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input, init) => {
    if (!String(input).startsWith("https://huggingface.co/")) return base(input, init);
    assert.equal(String(input), "https://huggingface.co/api/models/" + repository + "?blobs=true");
    return Promise.resolve(
      Response.json({
        id: repository,
        sha: "a".repeat(40),
        private: false,
        gated: false,
        siblings: [{ rfilename: "fixture.Q4_K_M.gguf", size, lfs: { size, sha256: "1".repeat(64) } }],
      }),
    );
  });
  const measure = () => {
    db.setSetting("worker.heartbeat", new Date().toISOString());
    db.insertServerMetricSample(
      sample(Date.now() - 1000, {
        memory_available_bytes: 10 * 1024 ** 3,
        memory_total_bytes: 16 * 1024 ** 3,
      }),
    );
  };
  measure();
  const review = await invoke("inspect_model", { repository: "https://huggingface.co/" + repository });
  assert.equal(review.capacity.fits, true);
  assert.equal(review.capacity.availableMemory, null);
  assert.equal(review.model.repository, repository);
  decide(false);
  await invoke("create_model", { reviewId: review.reviewId }, "NOT_CONFIRMED");
  assert.deepEqual((await invoke("list_models")).models, []);
  decide(true);
  measure();
  const install = await invoke("create_model", { reviewId: review.reviewId });
  const modelId = install.result.modelId;
  assert.equal(install.state, "accepted");
  assert.equal((await invoke("get_action", { planId: install.id })).progress.phase, "requested");
  assert.deepEqual(
    (await invoke("list_models")).models.map((m) => m.id),
    [modelId],
  );
  await invoke("test_model", { modelId }, "INSUFFICIENT_SCOPE");
}
