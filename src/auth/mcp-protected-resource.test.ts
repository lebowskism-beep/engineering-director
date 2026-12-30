import { describe, expect, it } from "vitest";
import {
  getMcpProtectedResourceMetadata,
  McpProtectedResourceConfigurationError,
} from "./mcp-protected-resource.js";

const env = {
  NEON_AUTH_OAUTH_RESOURCE: "https://apprentice.example/api/mcp",
  NEON_AUTH_BASE_URL: "https://auth.example/neon/tenant",
  NODE_ENV: "test",
} satisfies NodeJS.ProcessEnv;

describe("MCP protected-resource metadata", () => {
  it("publishes the exact MCP resource and its Neon authorization server", () => {
    expect(getMcpProtectedResourceMetadata("https://apprentice.example/.well-known/oauth-protected-resource/api/mcp", env)).toEqual({
      resource: "https://apprentice.example/api/mcp",
      authorization_servers: ["https://auth.example/neon/tenant"],
    });
  });

  it("rejects a resource that does not identify the canonical MCP endpoint", () => {
    expect(() => getMcpProtectedResourceMetadata(
      "https://apprentice.example/.well-known/oauth-protected-resource/api/mcp",
      { ...env, NEON_AUTH_OAUTH_RESOURCE: "https://apprentice.example/api/other" } as NodeJS.ProcessEnv,
    )).toThrow(McpProtectedResourceConfigurationError);
  });

  it("rejects metadata requests served from a non-canonical host", () => {
    expect(() => getMcpProtectedResourceMetadata(
      "https://preview.example/.well-known/oauth-protected-resource/api/mcp",
      env,
    )).toThrow(McpProtectedResourceConfigurationError);
  });

  it("rejects non-HTTPS or credential-bearing authorization servers", () => {
    expect(() => getMcpProtectedResourceMetadata(
      "https://apprentice.example/.well-known/oauth-protected-resource/api/mcp",
      { ...env, NEON_AUTH_BASE_URL: "http://user:pass@auth.example" } as NodeJS.ProcessEnv,
    )).toThrow(McpProtectedResourceConfigurationError);
  });
});
