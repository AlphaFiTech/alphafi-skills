// ESLint flat config (SPEC-ASK-007 §D4 job 2). Scope: the ESM `.mjs`
// scripts, shared lib and tests. Dynamic evaluation is forbidden outright —
// the scripts handle key material and must stay statically auditable.
import js from "@eslint/js";
import globals from "globals";
import prettier from "eslint-config-prettier";

export default [
  {
    ignores: ["node_modules/**", "package-lock.json"],
  },
  js.configs.recommended,
  prettier,
  {
    files: ["**/*.mjs"],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "module",
      globals: { ...globals.node },
    },
    rules: {
      "no-eval": "error",
      "no-new-func": "error",
      "no-implied-eval": "error",
      "no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
    },
  },
];
