import ts from "typescript";
import { validateWorkspaceText } from "./workspace-path.js";

export type StaticValidationKind = "typescript" | "javascript" | "json";
export type StaticValidationStatus = "passed" | "failed" | "unsupported";

export interface StaticValidationDiagnostic {
  line: number;
  column: number;
  message: string;
}

export interface StaticValidationResult {
  path: string;
  kind: StaticValidationKind | null;
  status: StaticValidationStatus;
  diagnostics: StaticValidationDiagnostic[];
  diagnosticCount: number;
  truncated: boolean;
}

const MAX_DIAGNOSTICS = 20;
const MAX_DIAGNOSTIC_MESSAGE_LENGTH = 500;

function extensionOf(path: string): string {
  const filename = path.slice(path.lastIndexOf("/") + 1);
  const dot = filename.lastIndexOf(".");
  return dot < 0 ? "" : filename.slice(dot).toLowerCase();
}

function boundedMessage(message: string): string {
  return message.length > MAX_DIAGNOSTIC_MESSAGE_LENGTH
    ? message.slice(0, MAX_DIAGNOSTIC_MESSAGE_LENGTH) + "…"
    : message;
}

export function validateStaticWorkspaceFile(
  path: string,
  content: string,
): StaticValidationResult {
  validateWorkspaceText(content);
  const extension = extensionOf(path);

  if (extension === ".json") {
    try {
      JSON.parse(content);
      return {
        path,
        kind: "json",
        status: "passed",
        diagnostics: [],
        diagnosticCount: 0,
        truncated: false,
      };
    } catch (error) {
      return {
        path,
        kind: "json",
        status: "failed",
        diagnostics: [{
          line: 1,
          column: 1,
          message: boundedMessage(error instanceof Error ? error.message : "Invalid JSON."),
        }],
        diagnosticCount: 1,
        truncated: false,
      };
    }
  }

  const scriptKinds: Record<string, { kind: StaticValidationKind; scriptKind: ts.ScriptKind }> = {
    ".ts": { kind: "typescript", scriptKind: ts.ScriptKind.TS },
    ".tsx": { kind: "typescript", scriptKind: ts.ScriptKind.TSX },
    ".mts": { kind: "typescript", scriptKind: ts.ScriptKind.TS },
    ".cts": { kind: "typescript", scriptKind: ts.ScriptKind.TS },
    ".js": { kind: "javascript", scriptKind: ts.ScriptKind.JS },
    ".jsx": { kind: "javascript", scriptKind: ts.ScriptKind.JSX },
    ".mjs": { kind: "javascript", scriptKind: ts.ScriptKind.JS },
    ".cjs": { kind: "javascript", scriptKind: ts.ScriptKind.JS },
  };
  const selected = scriptKinds[extension];

  if (!selected) {
    return {
      path,
      kind: null,
      status: "unsupported",
      diagnostics: [],
      diagnosticCount: 0,
      truncated: false,
    };
  }

  const transpiled = ts.transpileModule(content, {
    fileName: path,
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.Latest,
      jsx: ts.JsxEmit.ReactJSX,
    },
  });
  const allDiagnostics = (transpiled.diagnostics ?? []).filter(
    (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error,
  );
  const diagnostics = allDiagnostics.slice(0, MAX_DIAGNOSTICS).map((diagnostic) => {
    const position = diagnostic.file?.getLineAndCharacterOfPosition(diagnostic.start ?? 0)
      ?? { line: 0, character: 0 };
    return {
      line: position.line + 1,
      column: position.character + 1,
      message: boundedMessage(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")),
    };
  });

  return {
    path,
    kind: selected.kind,
    status: allDiagnostics.length === 0 ? "passed" : "failed",
    diagnostics,
    diagnosticCount: allDiagnostics.length,
    truncated: allDiagnostics.length > MAX_DIAGNOSTICS,
  };
}
