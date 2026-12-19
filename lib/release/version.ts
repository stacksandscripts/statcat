/**
 * Release versions: the tags a Statcat release is published under, v1.2.3.
 *
 * Shared by the install's update check (which finds the newest release),
 * the Settings page and the install scripts, so all agree on what "newer" means.
 */

export const RELEASE_VERSION = /^v(\d+)\.(\d+)\.(\d+)$/;

export function isReleaseVersion(value: string | null | undefined): value is string {
  return typeof value === 'string' && RELEASE_VERSION.test(value);
}

function parts(version: string): [number, number, number] {
  const match = RELEASE_VERSION.exec(version);
  if (!match) throw new Error(`not a release version: ${version}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Negative when a is older than b, zero when equal, positive when newer. */
export function compareVersions(a: string, b: string): number {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) {
    if (x[i] !== y[i]) return x[i]! - y[i]!;
  }
  return 0;
}

/** The newest release version among `tags`, ignoring anything else. */
export function newestVersion(tags: readonly string[]): string | null {
  let newest: string | null = null;
  for (const tag of tags) {
    if (!isReleaseVersion(tag)) continue;
    if (newest === null || compareVersions(tag, newest) > 0) newest = tag;
  }
  return newest;
}
