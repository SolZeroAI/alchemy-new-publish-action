import { defineConfig } from "oxlint"
import { agentToolIgnorePatterns, recommended } from "oxlint-plugin-solzero/config"

export default defineConfig({
  extends: [recommended],
  // A disable comment that suppresses nothing fails lint, so stale suppressions cannot pile up.
  options: { reportUnusedDisableDirectives: "error" },
  plugins: ["unicorn", "typescript", "oxc"],
  ignorePatterns: [...agentToolIgnorePatterns, "**/dist/**", "**/fixtures/**"],
  // oxlint-plugin-solzero 0.1.0 leaves correctness at oxlint's default warn.
  // Lint has no warning level, so these rules are errors here.
  categories: { correctness: "error" },
  rules: {
    "anti-slop/no-runtime-typeof": ["error", { allowInTypeGuards: true }],
    "solzero/no-colocated-tests": "error",
  },
})
