import { z } from "zod";
import { modelConnectionReview, modelDecision, cancelModelJob } from "../routes/inference.js";
import { inspectInput } from "./inference-catalog.js";
import { playgroundRequest } from "./inference-playground.js";

const session = { tags: ["Models"], security: [{ sessionCookie: [] }] };
const errors = {
  "400": { description: "Invalid input or confirmation" },
  "401": { description: "Session required" },
  "403": { description: "Access denied or CSRF check failed" },
  "404": { description: "Resource not found" },
  "409": { description: "Expired review, insufficient capacity or conflicting operation" },
  "429": { description: "Busy or rate limited" },
};
const post = (summary: string, input: z.ZodType, response: string, code = 200) => ({
  post: {
    ...session,
    summary,
    description: "Requires an administrator session and a valid CSRF header.",
    requestBody: {
      required: true,
      content: {
        "application/json": { schema: z.toJSONSchema(input, { io: "input", target: "draft-2020-12" }) },
      },
    },
    responses: { [code]: { description: response }, ...errors },
  },
});
export const modelApiPaths = {
  "/api/models": {
    get: {
      ...session,
      summary: "List model revisions, operation progress, connections and aggregate metrics",
      responses: {
        "200": {
          description:
            "Up to 50 managed models without credentials and playgroundAvailable for the private test channel",
        },
        ...errors,
      },
    },
  },
  "/api/models/inspect": post(
    "Review public Hugging Face weights and available server resources",
    inspectInput,
    "Capacity, immutable revision and a 15-minute one-use review ID for compatible files",
  ),
  "/api/models/connection-preview": post(
    "Review the impact of a production binding change",
    modelConnectionReview,
    "App revision, current live deployment and names of runtime-only variables",
  ),
  "/api/models/actions": post(
    "Submit a reviewed model operation",
    modelDecision,
    "Durable job receipt. Existing models require revision. Binding changes also require appRevision and deploymentId. Deletion requires the full repository name.",
    202,
  ),
  "/api/models/cancel": post(
    "Cancel a model operation before activation",
    cancelModelJob,
    "Current operation and cancellation request",
  ),
  "/api/models/predict": post(
    "Run a transient administrator prediction",
    playgroundRequest,
    "Output and elapsed milliseconds. No job or transcript is stored.",
  ),
};
