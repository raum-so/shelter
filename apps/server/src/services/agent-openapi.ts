import { z } from "zod";
import { outcome } from "../lib/agent-outcome.js";
import { agentAuthorizationExchange, agentAuthorizationQuery } from "../routes/agent-oauth.js";
import { agentAction, decisionSchema } from "./agent-plans.js";

const security = [{ bearerAuth: [] }];
const errors = {
  "400": { description: "Invalid request or confirmation" },
  "401": { description: "Sign in again" },
  "403": { description: "Missing permission or resource grant" },
  "404": { description: "Resource not found" },
  "409": { description: "Stale plan or resource conflict" },
  "429": { description: "Rate limit reached" }
};
const body = (schema: unknown) => ({ required: true, content: { "application/json": { schema } } });
const id = (prefix: string) => ({
  name: "id", in: "path", required: true, schema: { type: "string", pattern: "^" + prefix + "_[a-f0-9]{32}$" }
});
const read = (summary: string) => ({
  tags: ["Agents"], summary, security, responses: { "200": { description: summary }, ...errors }
});
const input = (schema: z.ZodType) => z.toJSONSchema(schema, { io: "input", target: "draft-2020-12" });
export const agentApiSchemas = {
  AgentAction: input(agentAction),
  AgentDecision: input(decisionSchema),
  AgentOutcome: input(outcome),
};
export const agentLogLimit = {
  name: "limit", in: "query", description: "Agent tokens only. Without after, return the newest entries in chronological order.",
  schema: { type: "integer", minimum: 1, maximum: 100, default: 40 }
};

const receipt = (description:string) => ({
  description,content:{"application/json":{schema:{$ref:"#/components/schemas/AgentOutcome"}}}
});

export const agentApiPaths = {
  "/api/agents/oauth/authorize": {
    get: {
      tags: ["Agents"], summary: "Start Codex desktop browser authorization with S256 PKCE", security: [],
      parameters: Object.entries(agentAuthorizationQuery.shape).map(([name, schema]) =>
        ({ name, in: "query", required: true, schema: input(schema) })),
      responses: { "302": { description: "Redirect to the authenticated Shelter consent screen" }, ...errors }
    }
  },
  "/api/agents/oauth/token": {
    post: {
      tags: ["Agents"], summary: "Exchange a single-use authorization code for a scoped agent bearer", security: [],
      requestBody: {
        required: true, content: { "application/x-www-form-urlencoded": { schema: input(agentAuthorizationExchange) } }
      },
      responses: { "200": { description: "Scoped agent bearer for the single verified exchange" }, ...errors }
    }
  },
  "/api/agents/devices": {
    post: {
      tags: ["Agents"], summary: "Start pairing with an operator-approved, single-use code", security: [],
      requestBody: body({ type: "object", additionalProperties: false }),
      responses: { "200": { description: "Keep device private. Show only code to the operator. Expires in ten minutes." }, ...errors }
    }
  },
  "/api/agents/devices/exchange": {
    post: {
      tags: ["Agents"], summary: "Poll for authorization with the private device proof", security: [],
      requestBody: body({ type: "object", required: ["device"], additionalProperties: false,
        properties: { device: { type: "string", writeOnly: true, pattern: "^[A-Za-z0-9_-]{43}$" } } }),
      responses: { "200": { description: "Pending, or a token returned once after administrator approval" }, ...errors }
    }
  },
  "/api/agents/models": {get:read("List granted model status, connections and aggregate runtime statistics")},
  "/api/agents/models/inspect": {post:{...read("Check an unrestricted Hugging Face model and server capacity before approval"),
    requestBody:body({type:"object",additionalProperties:false,required:["repository"],properties:{
      repository:{type:"string",maxLength:200},file:{type:"string",maxLength:200},task:{type:"string",enum:["generate","classify"]}}})}},
  "/api/agents/plans": {
    post: {
      tags: ["Agents"], summary: "Validate a scoped action and produce a five-minute, single-use plan", security,
      requestBody: body({ $ref: "#/components/schemas/AgentAction" }),
      responses: { "200": { description: "Plan ID, normalized action, target snapshot and expiry" }, ...errors }
    }
  },
  "/api/agents/plans/{id}": {
    parameters: [id("plan")], get: {
      ...read("Read the issuing token's plan state and sanitized result"),
      responses:{"200":receipt("Scoped receipt, current step and optional job timing"), ...errors}
    }
  },
  "/api/agents/plans/{id}/execute": {
    parameters: [id("plan")], post: {
      tags: ["Agents"], summary: "Decline or execute a plan after reviewing its exact target", security,
      description: "Validate permissions and target again. Send value only for environment. The client must collect approval. Never replay a timeout.",
      requestBody: body({ $ref: "#/components/schemas/AgentDecision" }),
      responses: { "200": receipt("Accepted or rejected. Follow the same receipt to completion."), ...errors }
    }
  },
  "/api/agents/host": { get: read("Read a reduced server sample with agent:host") },
  "/api/agents/projects/{id}/diagnosis": { parameters:[id("prj")],get:read("Correlate the live route, current deployment, worker and any granted runtime evidence") },
  "/api/agents/projects/{id}/traffic": { parameters:[id("prj"),{name:"domainId",in:"query",required:true,schema:{type:"string"}},
    {name:"range",in:"query",schema:{type:"string",enum:["24h","7d","30d"]}}],get:read("Aggregate traffic counts only with agent:analytics") },
  "/api/agents/projects/{id}/domains": { parameters: [id("prj")], get: read("Inspect granted project domains and DNS instructions") },
  "/api/agents/projects/{id}/runtime": {
    parameters: [id("prj"), agentLogLimit, { name: "after", in: "query", schema: { type: "integer", minimum: 0 } }],
    get: read("Read active deployment logs and metrics with agent:runtime")
  },
  "/api/agents/supabase": { get: read("List explicitly granted Supabase instances") },
  "/api/agents/supabase/{id}": { parameters: [id("sb")], get: read("Read instance, granted app connection, job and backup metadata") }
};
