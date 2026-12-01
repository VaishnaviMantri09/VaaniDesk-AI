/**
 * Browser-exposed configuration.
 *
 * NEXT_PUBLIC_* values are inlined into the bundle at `next build` time, so each
 * deployed environment needs its own build. Never put secrets in NEXT_PUBLIC_* variables.
 * Each variable must be referenced literally (process.env.NEXT_PUBLIC_X) to be inlined.
 */
export const env = {
  apiBaseUrl: (process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:8000").replace(/\/+$/, ""),
} as const;
