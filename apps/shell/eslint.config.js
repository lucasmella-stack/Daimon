// ESLint 9 (flat config) para @daimon/shell.
//
// Objetivo: cazar errores reales (hooks mal usados, variables muertas), NO
// imponer estilo sobre ~45k líneas ya escritas. El chequeo de tipos lo hace
// `tsgo --noEmit`, así que acá no usamos reglas type-aware (caras y
// redundantes): el parser corre sin `project`.
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import jsxA11y from "eslint-plugin-jsx-a11y";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "dist/**",
      "dist-*/**",
      "node_modules/**",
      "public/**",
      "coverage/**",
      "playwright-report/**",
      "test-results/**",
      "dev-dist/**",
      "**/*.bak.ts",
      "**/*.bak.tsx",
    ],
  },

  // Accesibilidad. `no-autofocus` queda afuera: los diálogos y los campos que abren
  // para escribir ponen el foco a propósito, que es lo que necesita el teclado.
  {
    files: ["src/**/*.tsx"],
    ignores: ["**/*.test.tsx"],
    plugins: { "jsx-a11y": jsxA11y },
    rules: {
      ...jsxA11y.flatConfigs.recommended.rules,
      "jsx-a11y/no-autofocus": "off",
      // Nuestro `Switch` es un <button> por dentro: una <label> que lo envuelve está bien asociada.
      "jsx-a11y/label-has-associated-control": ["error", { controlComponents: ["Switch"] }],
    },
  },

  // JS suelto (config de Vite/Playwright en JS, scripts): acá sí sirve
  // no-undef porque no hay TypeScript mirando.
  {
    files: ["**/*.{js,mjs,cjs}"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: { ...globals.node, ...globals.browser },
    },
    rules: {
      "no-undef": "error",
      "no-unsafe-negation": "error",
      "no-unsafe-optional-chaining": "error",
      "no-unsafe-finally": "error",
      "no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          ignoreRestSiblings: true,
        },
      ],
    },
  },

  // TypeScript / TSX.
  {
    files: ["**/*.{ts,tsx}"],
    extends: [tseslint.configs.base],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: { ...globals.browser, ...globals.node },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      // --- Bugs reales de React ---
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "error",
      // Fast Refresh: un módulo que mezcla componentes con otros exports
      // rompe el hot reload. Es aviso, no error.
      "react-refresh/only-export-components": [
        "warn",
        { allowConstantExport: true },
      ],

      // --- Código muerto / errores de sintaxis peligrosos ---
      // `no-undef` va apagado en TS a propósito: lo cubre el compilador y da
      // falsos positivos con tipos y globals de DOM.
      "no-undef": "off",
      "no-unused-vars": "off",
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          ignoreRestSiblings: true,
        },
      ],
      "no-unsafe-negation": "error",
      "no-unsafe-optional-chaining": "error",
      "no-unsafe-finally": "error",
      // Todo lo demás (estilo, formato, preferencias) queda apagado a
      // propósito: no heredamos ningún preset "recommended" completo.
    },
  },

  // Tests y e2e: mismos chequeos, más globals de vitest/playwright.
  {
    files: ["**/*.test.{ts,tsx}", "e2e/**/*.ts", "src/test/**/*.{ts,tsx}"],
    languageOptions: {
      globals: { ...globals.node },
    },
    rules: {
      "react-refresh/only-export-components": "off",
    },
  },

  // El config de ESLint y los configs de build no son componentes.
  {
    files: ["eslint.config.js", "vite.config.ts", "playwright.config.ts"],
    rules: {
      "react-refresh/only-export-components": "off",
    },
  },
);
