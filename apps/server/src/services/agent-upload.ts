import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { zipSync } from "fflate";
import type { AppConfig } from "../config.js";
import type { Database } from "../lib/database.js";
import type { DeploymentRow, ProjectRow } from "../types/models.js";
import { conflict, badRequest } from "../lib/errors.js";
import { localManifest, type LocalFile } from "../lib/local-publish.js";
import { publishUpload, replaceUploadedSource } from "../routes/projects.js";
import type { UploadService } from "./uploads.js";
import { assertActiveGrant, assertProjectGrant } from "./agent-access.js";
import { appRevision } from "./supabase-delivery.js";
import type { AgentAction } from "./agent-plans.js";

export async function publishLocalSource(
  config: AppConfig,
  db: Database,
  uploads: UploadService,
  tokenId: string,
  action: Extract<AgentAction, { kind: "upload-create" | "upload-publish" }>,
  files: LocalFile[],
  expectedState: unknown,
  accepted?: (receipt: { projectId: string; deploymentId: string; status: string }) => void,
) {
  let manifest: ReturnType<typeof localManifest>;
  try {
    manifest = localManifest(files);
  } catch {
    throw badRequest("Unsupported source", "INVALID_SOURCE");
  }
  if (
    manifest.manifest !== action.manifest ||
    manifest.size !== action.size ||
    manifest.fileCount !== action.fileCount
  )
    throw conflict("Local source changed", "SOURCE_CHANGED");
  const content = Buffer.from(
    zipSync(Object.fromEntries(files.map(({ path, data }) => [path, Buffer.from(data, "base64")])), {
      level: 0,
    }),
  );
  const archiveHash = createHash("sha256").update(content).digest("hex");
  const upload = uploads.create("source.zip", content.length);
  await uploads.putChunk(upload.id, 0, content);
  await uploads.complete(upload.id);
  const created = action.kind === "upload-create";
  const record = (project: ProjectRow, deployment: DeploymentRow) => {
    assertActiveGrant(
      db,
      tokenId,
      created
        ? ["agent:read", "agent:upload", "agent:create", "agent:deploy"]
        : ["agent:read", "agent:upload", "agent:deploy"],
    );
    if (created)
      db.sqlite
        .prepare("INSERT INTO agent_projects(token_id,project_id) VALUES(?,?)")
        .run(tokenId, project.id);
    assertProjectGrant(db, tokenId, project.id);
    db.sqlite
      .prepare(
        "INSERT INTO agent_upload_receipts(upload_id,archive_sha,deployment_id,token_id,manifest,created) VALUES(?,?,?,?,?,?)",
      )
      .run(upload.id, archiveHash, deployment.id, tokenId, manifest.manifest, Number(created));
    accepted?.({ projectId: project.id, deploymentId: deployment.id, status: deployment.status });
  };
  const result =
    action.kind === "upload-create"
      ? await publishUpload(config, db, uploads, { uploadId: upload.id, name: action.name }, record)
      : await replaceUploadedSource(db, uploads, action.projectId, { uploadId: upload.id }, record, () => {
          if (Buffer.from(appRevision(db, action.projectId), "hex").toString("base64url") !== expectedState)
            throw conflict("Project changed during upload", "PLAN_CHANGED");
        });
  return {
    projectId: result.project.id,
    deploymentId: result.deployment.id,
    status: result.deployment.status,
  };
}

export async function verifyLocalArchive(db: Database, deployment: DeploymentRow, archive: string) {
  const row = db.sqlite
    .prepare(
      `SELECT r.* FROM agent_upload_receipts r JOIN uploads u ON u.id=r.upload_id WHERE u.archive_path=?`,
    )
    .get(archive) as
    | { archive_sha: string; deployment_id: string; token_id: string; created: number }
    | undefined;
  if (!row) return;
  if (row.deployment_id === deployment.id) {
    assertActiveGrant(
      db,
      row.token_id,
      row.created
        ? ["agent:read", "agent:upload", "agent:create", "agent:deploy"]
        : ["agent:read", "agent:upload", "agent:deploy"],
    );
    assertProjectGrant(db, row.token_id, deployment.project_id);
  }
  const digest = createHash("sha256");
  let size = 0;
  for await (const chunk of createReadStream(archive)) {
    size += chunk.length;
    if (size > 3 * 1024 * 1024) throw new Error("Source archive size changed");
    digest.update(chunk);
  }
  if (digest.digest("hex") !== row.archive_sha) throw new Error("Source archive changed after review");
}
