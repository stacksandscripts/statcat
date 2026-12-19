/**
 * Prints the newest Statcat release published to the registry, e.g. v1.2.3.
 *
 *   node scripts/release/latest-tag.ts [--config <docker config.json>]
 *
 * Run by ops/update-check on the install machine, inside the release's tool
 * image, on Docker's default network (the database's network has no internet).
 * It asks ghcr.io for a pull token and lists the bundle's tags. Published
 * releases are public, so no login is needed; if the machine has one for
 * ghcr.io in the Docker config it is given (read-only), that login is used,
 * which covers a registry that asks for one. It prints nothing else and never
 * logs the login.
 */
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { newestVersion } from '../../lib/release/version.ts';

export const REGISTRY = 'ghcr.io';
export const BUNDLE_REPOSITORY = 'stacksandscripts/statcat-bundle';

/**
 * The base64 user:token Docker stored for `registry`, or null when the machine
 * has no login there and asks as anyone would. A login this check cannot read
 * is an error, not a silent anonymous request.
 */
export function loginFrom(configJson: string, registry: string = REGISTRY): string | null {
  const config = JSON.parse(configJson) as {
    auths?: Record<string, { auth?: string }>;
    credsStore?: string;
    credHelpers?: Record<string, string>;
  };
  const entry =
    config.auths?.[registry] ??
    config.auths?.[`https://${registry}`] ??
    config.auths?.[`${registry}/`];
  if (entry?.auth) return entry.auth;
  if (config.credHelpers?.[registry] || config.credsStore) {
    throw new Error(
      `docker keeps the ${registry} login in a credential helper, which this check cannot read. ` +
        'See docs/RUNBOOK.md, "New install", step 2.',
    );
  }
  return null;
}

type Fetch = (url: string, init?: { headers?: Record<string, string> }) => Promise<Response>;

/** Every tag of the bundle, following the registry's pages. */
export async function listTags(
  login: string | null,
  fetcher: Fetch = fetch,
  repository: string = BUNDLE_REPOSITORY,
): Promise<string[]> {
  const tokenResponse = await fetcher(
    `https://${REGISTRY}/token?service=${REGISTRY}&scope=repository:${repository}:pull`,
    login ? { headers: { Authorization: `Basic ${login}` } } : {},
  );
  if (!tokenResponse.ok) {
    throw new Error(
      login
        ? `the registry refused the login (HTTP ${tokenResponse.status}).`
        : `the registry asks for a login (HTTP ${tokenResponse.status}); this machine is not logged in to ${REGISTRY}.`,
    );
  }
  const { token } = (await tokenResponse.json()) as { token?: string };
  if (!token) throw new Error('the registry gave no pull token.');

  const tags: string[] = [];
  let next: string | null = `/v2/${repository}/tags/list?n=1000`;
  for (let page = 0; next && page < 50; page++) {
    const response: Response = await fetcher(`https://${REGISTRY}${next}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) {
      throw new Error(
        !login && (response.status === 401 || response.status === 403)
          ? `the registry asks for a login (HTTP ${response.status}); this machine is not logged in to ${REGISTRY}.`
          : `listing tags failed (HTTP ${response.status}).`,
      );
    }
    const body = (await response.json()) as { tags?: string[] | null };
    tags.push(...(body.tags ?? []));
    // Link: </v2/...?last=x&n=1000>; rel="next"
    next = /<([^>]+)>;\s*rel="next"/.exec(response.headers.get('link') ?? '')?.[1] ?? null;
  }
  return tags;
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { config: { type: 'string' } }, strict: true });
  try {
    const login = values.config ? loginFrom(readFileSync(values.config, 'utf8')) : null;
    const newest = newestVersion(await listTags(login));
    if (!newest) throw new Error('the registry has no release yet.');
    console.log(newest);
  } catch (error) {
    console.error(`latest-tag: ${(error as Error).message}`);
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await main();
}
