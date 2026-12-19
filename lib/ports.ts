/**
 * Where each copy of the app runs, decided in one place.
 *
 * Production listens on 3000 and lives in /opt/statcat. Development and the
 * test suites can end up on a machine that also runs an install (a pilot, or
 * the owner's own), and a development tool that reached production would sign
 * in, close periods and write entries against the live app: the end-to-end
 * suite reuses whatever server already answers on its port. So each copy has
 * its own port, and the development tools refuse production's port and
 * production's checkout.
 *
 * No imports, so the Node scripts and the Playwright config can load it as is.
 */

export const PRODUCTION_PORT = 3000;
export const PRODUCTION_DIR = '/opt/statcat';

/** `npm run dev`. */
export const DEV_PORT = 3300;

/** The server the end-to-end suite starts for itself. */
export const E2E_PORT = 3400;

/**
 * Why a development tool must not run here, or an empty list.
 *
 * Pure, so the rule is tested without starting anything.
 */
export function developmentProblems(
  tool: string,
  { port, cwd }: { port: number; cwd: string },
): string[] {
  const problems: string[] = [];
  if (port === PRODUCTION_PORT) {
    problems.push(`${tool} would use port ${PRODUCTION_PORT}, which is production's.`);
  }
  if (cwd === PRODUCTION_DIR || cwd.startsWith(`${PRODUCTION_DIR}/`)) {
    problems.push(`${tool} is running in ${PRODUCTION_DIR}, the production checkout.`);
  }
  return problems;
}

/** Throws with every problem, so a refusal says all that is wrong at once. */
export function assertDevelopment(tool: string, where: { port: number; cwd: string }): void {
  const problems = developmentProblems(tool, where);
  if (problems.length > 0) {
    throw new Error(
      [
        `Refusing to start ${tool}: it would touch production.`,
        ...problems.map((problem) => `  - ${problem}`),
        '',
        `Development runs on ${DEV_PORT} and the end-to-end suite on ${E2E_PORT}, from the`,
        `development checkout. Production is changed only by a release, from ${PRODUCTION_DIR}.`,
      ].join('\n'),
    );
  }
}
