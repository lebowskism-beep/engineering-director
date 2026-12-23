import { defineConfig } from "vitest/config";
export default defineConfig({
  esbuild: { tsconfigRaw: { compilerOptions: { jsx: "react-jsx" } } },
  test: { include: ["src/**/*.test.ts", "app/**/*.test.ts"], environment: "node" },
});
