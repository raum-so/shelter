import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { ErrorCode, ListResourcesRequestSchema, McpError, ReadResourceRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { projectCardHtml } from "./project-card-view.js";
import { resourceCardHtml } from "./resource-card-view.js";

const titles = {
  "project-card": "Shelter deployment card",
  projects: "Shelter project overview",
  domains: "Shelter domains",
  previews: "Shelter previews",
  logs: "Shelter logs",
  databases: "Shelter databases",
  models:"Shelter private models",
  diagnosis:"Shelter production diagnosis",
  traffic:"Shelter traffic summary"
};

export function cardUi(kind: keyof typeof titles) {
  return { resourceUri: `ui://shelter/${kind}.html`, preferredModelDisplayMode: "inline" as const };
}

export function registerCards(server: Server) {
  const resources = new Map(Object.entries(titles).map(([key, name]) => {
    const kind = key as keyof typeof titles;
    const { resourceUri: uri } = cardUi(kind);
    return [uri, { kind, descriptor: { uri, name, mimeType: "text/html;profile=mcp-app" } }] as const;
  }));
  server.registerCapabilities({ resources: {} });
  server.setRequestHandler(ListResourcesRequestSchema, () => ({ resources: Array.from(resources.values(), row => row.descriptor) }));
  server.setRequestHandler(ReadResourceRequestSchema, ({ params }) => {
    const resource = resources.get(params.uri);
    if (!resource) throw new McpError(ErrorCode.InvalidParams, "Unknown resource.");
    const { descriptor, kind } = resource;
    const text = kind === "project-card" ? projectCardHtml : resourceCardHtml(kind);
    return { contents: [{ ...descriptor, text, _meta: { ui: { csp: {}, prefersBorder: false } } }] };
  });
}
