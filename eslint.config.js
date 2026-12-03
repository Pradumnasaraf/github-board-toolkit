import js from "@eslint/js";
import globals from "globals";

export default [
  { ignores: ["node_modules/", "dist/"] },
  js.configs.recommended,
  {
    files: ["src/**/*.js"],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "script",
      globals: { ...globals.browser, ...globals.webextensions, ...globals.serviceworker },
    },
    rules: {
      eqeqeq: ["error", "always"],
      "no-implied-eval": "error",
      "no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "prefer-const": "error",
      "no-restricted-properties": ["error", { property: "innerHTML", message: "Build DOM nodes; never parse strings as HTML." }],
    },
  },
  {
    files: ["eslint.config.js", "scripts/**/*.mjs", "test/**/*.mjs"],
    languageOptions: { sourceType: "module", globals: globals.node },
  },
];
