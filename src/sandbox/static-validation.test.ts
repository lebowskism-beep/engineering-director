import { describe, expect, it } from "vitest";
import { validateStaticWorkspaceFile } from "./static-validation.js";

describe("validateStaticWorkspaceFile", () => {
  it("validates TypeScript syntax without executing the file", () => {
    const result = validateStaticWorkspaceFile(
      "src/example.ts",
      "export const answer: number = 42;\n",
    );
    expect(result).toMatchObject({
      path: "src/example.ts",
      kind: "typescript",
      status: "passed",
      diagnosticCount: 0,
      diagnostics: [],
    });
  });

  it("reports TypeScript syntax errors with line and column", () => {
    const result = validateStaticWorkspaceFile(
      "src/broken.ts",
      "const answer: number = ;\n",
    );
    expect(result.status).toBe("failed");
    expect(result.kind).toBe("typescript");
    expect(result.diagnostics[0]).toMatchObject({
      line: 1,
      column: 25,
    });
    expect(result.diagnosticCount).toBeGreaterThan(0);
  });

  it("validates JavaScript and JSX syntax", () => {
    expect(validateStaticWorkspaceFile("src/app.jsx", "export default () => <main />;").status)
      .toBe("passed");
    expect(validateStaticWorkspaceFile("src/app.js", "function {").status).toBe("failed");
  });

  it("validates JSON and reports malformed JSON", () => {
    expect(validateStaticWorkspaceFile("package.json", '{"scripts":{"test":"vitest"}}').status)
      .toBe("passed");
    expect(validateStaticWorkspaceFile("package.json", '{"scripts":').status).toBe("failed");
  });

  it("marks unsupported formats as unsupported rather than passed", () => {
    const result = validateStaticWorkspaceFile("src/styles.css", "body { color: red; }");
    expect(result).toMatchObject({ kind: null, status: "unsupported" });
  });

  it("caps diagnostic count and message length", () => {
    const invalid = Array.from({ length: 30 }, () => "const = ;").join("\n");
    const result = validateStaticWorkspaceFile("many-errors.ts", invalid);
    expect(result.status).toBe("failed");
    expect(result.diagnosticCount).toBeGreaterThan(20);
    expect(result.diagnostics).toHaveLength(20);
    expect(result.truncated).toBe(true);
    expect(result.diagnostics.every((item) => item.message.length <= 501)).toBe(true);
  });

  it("rejects NUL-containing and oversized source text", () => {
    expect(() => validateStaticWorkspaceFile("bad.ts", "const value = '\0';"))
      .toThrow();
    expect(() => validateStaticWorkspaceFile("large.ts", "x".repeat(100_001)))
      .toThrow();
  });
});
