import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // Data boundary: UI and app code read data only through the async data-access layer
    // (@/lib/data/*). Mock records are an implementation detail of that layer, so they can be
    // replaced by real API calls without touching any page or component.
    files: ["src/**/*.{ts,tsx,mts}"],
    ignores: ["src/lib/data/**", "src/lib/mock/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/lib/mock", "@/lib/mock/*", "**/lib/mock", "**/lib/mock/*", "**/mock", "**/mock/*"],
              message:
                "Import data through @/lib/data/* instead. Mock records are private to the data-access layer.",
            },
          ],
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
