import { z } from 'zod';

/**
 * Server environment contract.
 *
 * Server-only by construction: no name here is prefixed `NEXT_PUBLIC_`, so
 * nothing in this module can reach the browser bundle. Anything the client
 * genuinely needs must be declared separately and deliberately.
 *
 * Validation is lazy so that `next build` does not require a live database.
 * The first call to `serverEnv()` at runtime validates and caches, and a
 * missing or malformed value fails loudly at that point rather than producing
 * undefined behaviour deep inside a query.
 */
const serverEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),

  /**
   * PostgreSQL connection string for the least-privilege application role.
   * This role holds no DELETE privilege and cannot write the audit trail, so
   * the running application cannot bypass the history rules by accident.
   */
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),

  /** IANA business timezone. All business dates are interpreted here. */
  APP_TIMEZONE: z.string().min(1).default('America/New_York'),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

/**
 * Validates an environment source. Exported so tests can supply a plain object
 * instead of mutating the real `process.env`.
 */
export function parseServerEnv(source: Record<string, string | undefined>): ServerEnv {
  const parsed = serverEnvSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `  ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid server environment:\n${issues}`);
  }
  return parsed.data;
}

let cached: ServerEnv | undefined;

export function serverEnv(): ServerEnv {
  cached ??= parseServerEnv(process.env);
  return cached;
}

/** Test helper. Clears the memoised environment so a test can vary it. */
export function resetServerEnvCache(): void {
  cached = undefined;
}
