const read = [{ bearerAuth: [] }, { sessionCookie: [] }];
const session = [{ sessionCookie: [] }];
const errors = {
  "400": { description: "Invalid input" },
  "401": { description: "Authentication required" },
  "403": { description: "Missing scope or session" },
  "409": { description: "Resource conflict" },
};
const id = {
  name: "id",
  in: "path",
  required: true,
  schema: { type: "string", pattern: "^sb_[a-f0-9]{32}$" },
};
const body = (schema: unknown) => ({
  required: true,
  content: { "application/json": { schema } },
});
const workspacePath = (summary: string, method = "post") => ({
  parameters: [id],
  [method]: {
    tags: ["Supabase"],
    summary,
    security: session,
    responses: {
      [method === "get" ? "200" : "202"]: {
        description: method === "get" ? "Result" : "Queued operation",
      },
      ...errors,
    },
  },
});
const backupId = { name:"backupId", in:"path", required:true, schema:{ type:"string", pattern:"^sbb_[a-f0-9]{32}$" }};
const savedStorage = (summary:string) => ({
  ...workspacePath(summary).post,
  requestBody: {
    required:false, content: {"application/json": {schema:{
      type:"object",additionalProperties:false,properties:{storageRevision:{type:"string",pattern:"^[a-f0-9]{64}$"}}
    }}}
  },
});
export const supabaseOpenApiPaths = {
  "/api/supabase/{id}/backups/{backupId}/verify": {
    parameters:[id, backupId], post:workspacePath("Restore a compatible backup to an isolated test instance").post,
  },
  "/api/supabase/{id}/backups/{backupId}/upload": {
    parameters:[id, backupId], post:savedStorage("Verify the encrypted archive and copy it to the saved storage"),
  },
  "/api/supabase/{id}/backup-policy/check": {
    parameters:[id], post:savedStorage("Check the saved external storage with a temporary object"),
  },
  "/api/supabase/connection-preview":{post:{tags:["Supabase"],security:read,summary:"Review production variables, conflicts and sign-in destinations",
    description:"Requires projects:write and environment:write. Omit instanceId for a new instance. Include the same siteUrl and projectId on create.",
    requestBody:body({type:"object",required:["projectId"],properties:{instanceId:{type:"string"},projectId:{type:"string"},siteUrl:{type:"string"},urlVariable:{type:"string"},keyVariable:{type:"string"}}}),
    responses:{"200":{description:"A configuration revision, changes and names only"},...errors}}},
  "/api/supabase/import-inventory":{get:{tags:["Supabase"],security:session,summary:"Read the fixed source inventory query",responses:{"200":{description:"Read-only SQL"},...errors}}},
  "/api/supabase/{id}/import-review":workspacePath("Compare inventory metadata without uploading a database dump"),
  "/api/supabase/{id}/smtp/test-email":{parameters:[id],post:{
    tags:["Supabase"],security:session,summary:"Test a proposed sender to the signed-in administrator",
    responses:{"200":{description:"SMTP accepted the message. Inbox delivery is not guaranteed."},...errors}}},
  "/api/supabase/{id}/connections/{projectId}/cancel":{
    parameters:[id,{name:"projectId",in:"path",required:true,schema:{type:"string"}}],
    post:{tags:["Supabase"],security:session,summary:"Cancel the exact operation during preparation",
      requestBody:body({type:"object",additionalProperties:false,required:["operationId"],properties:{operationId:{type:"string",pattern:"^sbd_[a-f0-9]{32}$"}}}),
      responses:{"200":{description:"Preparation cancelled. Existing data and saved settings are retained."},...errors}}},
  "/api/supabase/{id}/connections/{projectId}/redirect":{
    parameters:[id,{name:"projectId",in:"path",required:true,schema:{type:"string"}}],
    post:{tags:["Supabase"],security:session,summary:"Approve the primary app address as an additional sign-in destination",
      requestBody:body({type:"object",additionalProperties:false,required:["siteUrl"],properties:{siteUrl:{type:"string",format:"uri"}}}),
      responses:{"202":{description:"Sign-in update queued"},...errors}}},
  "/api/supabase/{id}/connections/{projectId}/check":{...workspacePath("Probe the exact current app connection"),parameters:[id,{name:"projectId",in:"path",required:true,schema:{type:"string"}}]},
  "/api/supabase/{id}/functions": {
    ...workspacePath("List function metadata", "get"),
    post: {
      tags: ["Supabase"],
      summary: "Validate and deploy a versioned function",
      security: session,
      description:
        "Browser session and CSRF required. Supply name, source (up to 256 KiB UTF-8) and expectedHash (null to create, current hash to update). Existing functions are never overwritten without a matching hash.",
      responses: { "202": { description: "Queued operation" }, ...errors },
    },
  },
  "/api/supabase/{id}/functions/refresh": workspacePath(
    "Refresh the bounded function catalog from disk",
  ),
  "/api/supabase/{id}/functions/{name}": {
    parameters: [
      id,
      { name: "name", in: "path", required: true, schema: { type: "string" } },
    ],
    get: {
      tags: ["Supabase"],
      summary: "Read current source or a versionId and history",
      security: session,
      responses: {
        "200": { description: "Source and version metadata" },
        ...errors,
      },
    },
    delete: {
      tags: ["Supabase"],
      summary: "Remove an endpoint while retaining versions",
      security: session,
      responses: {
        "202": { description: "Queued removal; expectedHash required" },
        ...errors,
      },
    },
  },
  "/api/supabase/{id}/backup-policy": {
    parameters: [id],
    get: {
      tags: ["Supabase"],
      summary: "Read schedule and redacted storage settings",
      security: session,
      responses: { "200": { description: "Policy" }, ...errors },
    },
    put: {
      tags: ["Supabase"],
      summary: "Configure daily UTC backups and optional weekly restore tests",
      description: "Pass the policyRevision returned by GET. A changed schedule, destination or credential returns 409 BACKUP_POLICY_CHANGED and leaves the saved settings intact.",
      security: session,
      requestBody: body({
        type: "object", additionalProperties: false, required: ["enabled","hourUtc","destination"],
        properties: {
          policyRevision: { type: "string", pattern: "^[a-f0-9]{64}$" },
          enabled: { type: "boolean" }, verifyWeekly: { type: "boolean", default: false },
          hourUtc: { type: "integer", minimum: 0, maximum: 23 }, destination: { enum: ["local","s3"] },
          s3: {
            type: "object", additionalProperties: false, required: ["endpoint","region","bucket","accessKeyId"],
            properties: {
              endpoint: { type: "string", format: "uri" }, region: { type: "string" },
              bucket: { type: "string" }, accessKeyId: { type: "string" },
              secretAccessKey: { type: "string", writeOnly: true },
            },
          },
        },
      }),
      responses: {
        "200": { description: "Saved policy; secret never returned" },
        ...errors,
      },
    },
  },
  "/api/supabase": {
    get: {
      tags: ["Supabase"],
      summary: "List managed instances without credentials",
      security: read,
      responses: {
        "200": { description: "Instances with job and backup metadata" },
        ...errors,
      },
    },
    post: {
      tags: ["Supabase"],
      summary: "Create a managed Supabase instance",
      description:
        "Requires projects:write and domains:write. Worker installs the pinned stack asynchronously. Hostnames must be distinct and available in connected Cloudflare zones.",
      security: read,
      requestBody: body({
        type: "object",
        additionalProperties: false,
        required: ["name", "apiHostname", "studioHostname"],
        anyOf: [{ required: ["siteUrl"] }, { required: ["connection"] }],
        properties: {
          name: { type: "string", minLength: 2, maxLength: 80 },
          apiHostname: { type: "string" },
          studioHostname: { type: "string" },
          siteUrl: {
            type: "string",
            format: "uri",
            description: "Defaults to the connected app website when available",
          },
          connection: {
            type: "object",
            additionalProperties: false,
            required: ["projectId"],
            properties: {
              projectId: { type: "string" },
              urlVariable: { type: "string" },
              keyVariable: { type: "string" },
              replace: { type: "boolean", default: false }, publish:{type:"boolean",default:false},revision:{type:"string",pattern:"^[a-f0-9]{64}$"},
            },
          },
          redirectUrls: {
            type: "array",
            maxItems: 20,
            items: { type: "string", format: "uri" },
          },
          smtpSource: {
            type: "string",
            enum: ["global", "custom", "disabled"],
          },
          smtp: {
            type: "object",
            additionalProperties: false,
            required: [
              "host",
              "port",
              "user",
              "sender",
              "adminEmail",
              "password",
            ],
            properties: {
              host: { type: "string" },
              port: { type: "integer", const: 465 },
              user: { type: "string" },
              sender: { type: "string" },
              adminEmail: { type: "string", format: "email" },
              password: { type: "string", writeOnly: true },
            },
          },
        },
      }),
      responses: {
        "202": { description: "Instance and queued job ID" },
        ...errors,
      },
    },
  },
  "/api/supabase/{id}": {
    parameters: [id],
    get: {
      tags: ["Supabase"],
      summary: "Read instance status",
      security: read,
      responses: {
        "200": { description: "Instance with job and backup metadata" },
        "404": { description: "Instance not found" },
        ...errors,
      },
    },
  },
  "/api/supabase/{id}/actions": {
    parameters: [id],
    post: {
      tags: ["Supabase"],
      summary: "Queue a Supabase operation",
      description:
        "Requires deployments:write. Restore requires a completed same-version backupId. Restore, archive and API-key rotation require confirmation exactly matching the instance name. Archive retains data. Backup briefly stops this instance.",
      security: read,
      requestBody: body({
        type: "object",
        additionalProperties: false,
        required: ["action"],
        properties: {
          action: {
            type: "string",
            enum: [
              "start",
              "stop",
              "backup",
              "restore",
              "rotate",
              "rotate-keys",
              "archive",
            ],
          },
          backupId: { type: "string" },
          confirmation: { type: "string" },
        },
      }),
      responses: { "202": { description: "Queued job ID" }, ...errors },
    },
  },
  "/api/supabase/{id}/credentials": {
    parameters: [id],
    post: {
      tags: ["Supabase"],
      summary: "Reveal credentials after password reauthentication",
      description:
        "Administrator browser session and CSRF token required. Never accepts API tokens. Response is not cached.",
      security: session,
      requestBody: body({
        type: "object",
        additionalProperties: false,
        required: ["currentPassword"],
        properties: { currentPassword: { type: "string", writeOnly: true } },
      }),
      responses: {
        "200": {
          description: "Sensitive credentials and loopback database port",
        },
        ...errors,
      },
    },
  },
  "/api/supabase/connections": {
    get: {
      tags: ["Supabase"],
      summary: "List app connections and eligible app options",
      security: read,
      responses: {
        "200": {
          description:
            "Connection states, nextStep for each app, suggested variable names and app websites. Credentials are excluded.",
        },
        ...errors,
      },
    },
  },
  "/api/supabase/{id}/connections/{projectId}": {
    parameters: [
      id,
      {
        name: "projectId",
        in: "path",
        required: true,
        schema: { type: "string" },
      },
    ],
    delete: {
      tags: ["Supabase"],
      summary: "Disconnect an app and remove unchanged managed variables",
      description:
        "Requires projects:write and environment:write. Edited variables and Supabase data are retained. A redeployment may be required.",
      security: read,
      responses: {
        "200": { description: "environmentRetained and redeployRequired" },
        ...errors,
      },
    },
  },
  "/api/supabase/{id}/connections": {
    parameters: [id],
    post: {
      tags: ["Supabase"],
      summary: "Link public connection variables to an application",
      description:
        "Requires environment:write, projects:write and deployments:write. Persists an app connection and prepares only the public API URL and anon key. Exact app sign-in destinations may queue an Auth restart. Existing values require explicit replacement. Send publish and the matching preview revision to deploy and test in one reviewed operation.",
      security: read,
      requestBody: body({
        type: "object",
        additionalProperties: false,
        required: ["projectId"],
        properties: {
          projectId: { type: "string" },
          urlVariable: {
            type: "string",
            description: "Defaults to the app framework convention",
          },
          keyVariable: {
            type: "string",
            description: "Defaults to the app framework convention",
          },
          siteUrl: { type: "string", format: "uri" },
          replace: { type: "boolean", default: false }, publish:{type:"boolean",default:false},revision:{type:"string",pattern:"^[a-f0-9]{64}$"},
        },
      }),
      responses: {
        "200": {
          description:
            "Persisted connection status, variable names and redeployRequired",
        },
        ...errors,
      },
    },
  },
};
