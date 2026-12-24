import Link from 'next/link';
import { getBusinessSettings } from '@/lib/settings/business';
import { requireCapability } from '@/lib/auth/current';
import { shopTime } from '@/lib/reporting/today';
import { formatDayOf } from '@/lib/reporting/days';
import { can } from '@/lib/auth/authorize';
import { listSessions, listUsers } from '@/lib/auth/directory';
import { AppShell } from '@/components/app-shell';
import { DirectorySearch } from '@/components/directory-search';
import { FinancialAction } from '@/components/financial-action';
import { normalizeKey } from '@/lib/normalize';
import { DataTable, type Column } from '@/components/data-table';
import { listShops, tradingShops, type Shop } from '@/lib/shops/shops';
import {
  InviteForm,
  ResetLinkForm,
  RevokeSessionForm,
  RoleForm,
  ShopsForm,
  StatusForm,
  type ShopOption,
} from './user-forms';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Accounts' };

const COLUMNS: Column[] = [
  { key: 'person', header: 'Account', lead: true, opens: true },
  { key: 'role', header: 'Role', slip: 'eyebrow' },
  { key: 'shops', header: 'Shops' },
  { key: 'state', header: 'State', slip: 'state' },
  { key: 'sessions', header: 'Signed in', numeric: true, slip: 'meta' },
  { key: 'lastLogin', header: 'Last sign-in' },
];

const ROLE_LABEL: Record<string, string> = {
  owner: 'Owner',
  admin: 'Administrator',
  member: 'Member',
};

function stateOf(user: {
  status: string;
  hasPassword: boolean;
  invitePending: boolean;
  lockedUntil: Date | null;
}) {
  if (user.status === 'inactive') return <span className="badge is-critical">Suspended</span>;
  if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
    return <span className="badge is-warn">Locked out</span>;
  }
  if (!user.hasPassword) {
    return user.invitePending ? (
      <span className="badge">Invited</span>
    ) : (
      // No password and no live link: nobody can get in and nothing is coming.
      <span className="badge is-warn">Needs a link</span>
    );
  }
  return <span className="muted">Active</span>;
}

/** Where an account works, in words: every shop, or the shops by name. */
function shopsOf(
  account: { allShops: boolean; shopIds: number[] },
  shops: readonly Shop[],
): string {
  if (account.allShops) return 'Every shop';
  const names = shops.filter((shop) => account.shopIds.includes(shop.id)).map((shop) => shop.name);
  return names.length > 0 ? names.join(', ') : 'None';
}

/**
 * The shops an account's form offers: the trading ones, and any retired shop
 * it already works at, so saving it unchanged changes nothing.
 */
function shopOptions(shops: readonly Shop[], given: readonly number[] = []): ShopOption[] {
  return shops
    .filter((shop) => !shop.retired || given.includes(shop.id))
    .map(({ id, name, retired }) => ({ id, name, retired }));
}

async function activeSessionsFor(accountId: string) {
  const sessions = await listSessions(accountId, 10);
  const now = Date.now();
  return sessions.filter((session) => !session.revokedAt && session.expiresAt.getTime() > now);
}

export default async function UsersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireCapability('users:read', '/users');
  const params = await searchParams;
  const business = await getBusinessSettings();
  const [users, shops] = await Promise.all([listUsers(), listShops()]);
  // Which shops each account works at matters only once there are two.
  const columns = shops.length > 1 ? COLUMNS : COLUMNS.filter(({ key }) => key !== 'shops');
  const mayManage = can(user, 'users:manage');
  const maySuspend = can(user, 'users:suspend');
  const query = typeof params.q === 'string' ? params.q.trim().slice(0, 120) : '';
  const needle = normalizeKey(query);
  const visible = needle
    ? users.filter(
        (u) =>
          normalizeKey(u.displayName ?? '').includes(needle) ||
          normalizeKey(u.email).includes(needle),
      )
    : users;

  // Resolve selections against the authorized directory. Only the selected
  // account's session details are loaded.
  const account = maySuspend ? users.find(({ id }) => id === params.account) : undefined;
  const live = account ? await activeSessionsFor(account.id) : [];
  const resultsHref = query ? `/users?q=${encodeURIComponent(query)}` : '/users';
  const hrefFor = (id: string) =>
    `${resultsHref}${query ? '&' : '?'}account=${encodeURIComponent(id)}`;

  return (
    <AppShell user={user}>
      <main className="page admin-directory">
        <header className="page-head directory-heading">
          <div>
            <p className="page-eyebrow">Admin</p>
            <h1>Accounts</h1>
            <p>Review access, roles, and active sessions.</p>
          </div>
          {mayManage && !account ? (
            <FinancialAction
              trigger="Add account"
              title="Add an account"
              description="The invitee chooses their password through a one-time setup link."
              eyebrow={false}
            >
              <InviteForm shops={shopOptions(tradingShops(shops))} />
            </FinancialAction>
          ) : null}
        </header>

        {account ? (
          <section className="panel directory-detail" aria-label="Account details">
            <header className="panel-head">
              <div>
                <h2>{account.displayName ?? account.email}</h2>
                {account.id === user.id ? <p className="muted small">Your account</p> : null}
              </div>
              <Link href={resultsHref} className="button secondary">
                Back to accounts
              </Link>
            </header>
            <div className="panel-body directory-detail-body" key={account.id}>
              <dl className="directory-facts">
                <div>
                  <dt>Email</dt>
                  <dd>{account.email}</dd>
                </div>
                <div>
                  <dt>Role</dt>
                  <dd>{ROLE_LABEL[account.role] ?? account.role}</dd>
                </div>
                <div>
                  <dt>State</dt>
                  <dd>{stateOf(account)}</dd>
                </div>
                <div>
                  <dt>Last sign-in</dt>
                  <dd>
                    {account.lastLoginAt
                      ? shopTime(account.lastLoginAt, business.timezone)
                      : 'Never'}
                  </dd>
                </div>
              </dl>

              <section className="directory-setting" aria-label="Access">
                <h3>Access</h3>
                {account.role !== 'owner' || mayManage ? (
                  <>
                    {account.id === user.id ? null : (
                      <p className="muted small">
                        {account.status === 'active'
                          ? 'Suspending signs them out and blocks sign-in until access is restored.'
                          : 'Suspended. They cannot sign in.'}
                      </p>
                    )}
                    <StatusForm
                      userId={account.id}
                      name={account.displayName ?? account.email}
                      activeSessions={account.activeSessions}
                      status={account.status}
                      isSelf={account.id === user.id}
                      mayRestore={mayManage}
                    />
                  </>
                ) : (
                  <p className="muted small">An owner manages access for this account.</p>
                )}
              </section>
              <section className="directory-setting" aria-label="Account shops">
                <h3>Shops</h3>
                {account.role === 'owner' ? (
                  <p className="muted small">An owner works in every shop.</p>
                ) : mayManage ? (
                  <ShopsForm
                    userId={account.id}
                    shops={shopOptions(shops, account.shopIds)}
                    allShops={account.allShops}
                    shopIds={account.shopIds}
                  />
                ) : (
                  <p className="muted small">{shopsOf(account, shops)}</p>
                )}
              </section>
              {mayManage ? (
                <>
                  <section className="directory-setting" aria-label="Account role">
                    <h3>Role</h3>
                    <p className="muted small">What they may see and change.</p>
                    <RoleForm userId={account.id} role={account.role} />
                  </section>
                  <section className="directory-setting" aria-label="Setup link">
                    <h3>Setup link</h3>
                    <p className="muted small">
                      A one-time link for choosing a password, for a new account or a forgotten
                      password.
                    </p>
                    <ResetLinkForm userId={account.id} email={account.email} />
                  </section>
                </>
              ) : null}
              <section className="directory-setting" aria-label="Account sessions">
                <h3>Sessions</h3>
                {account.activeSessions > live.length ? (
                  <p className="muted small">
                    Showing {live.length.toLocaleString()} of{' '}
                    {account.activeSessions.toLocaleString()} active sessions from the 10 most
                    recent sign-ins.
                  </p>
                ) : null}
                {live.length > 0 ? (
                  <ul className="detail-list directory-sessions">
                    {live.map((session) => (
                      <li key={session.id}>
                        <div>
                          <time dateTime={session.lastSeenAt.toISOString()}>
                            {shopTime(session.lastSeenAt, business.timezone)}
                          </time>
                          <p className="muted small">{session.ipAddress ?? 'Unknown address'}</p>
                          {session.userAgent ? (
                            <p className="muted small">{session.userAgent.slice(0, 60)}</p>
                          ) : null}
                        </div>
                        {account.role !== 'owner' || mayManage ? (
                          <RevokeSessionForm
                            userId={account.id}
                            sessionId={session.id}
                            name={account.displayName ?? account.email}
                          />
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : account.activeSessions === 0 ? (
                  <p className="muted small">No active sessions.</p>
                ) : null}
              </section>
            </div>
          </section>
        ) : (
          <>
            <DirectorySearch
              action="/users"
              label="Search accounts"
              placeholder="Search by name or email"
              query={query}
              clearHref="/users"
            />
            <DataTable
              title="Who has access"
              noun="accounts"
              caption="Every account on this device, owners first"
              action={
                <span className="muted small">
                  {query ? `${visible.length.toLocaleString()} of ` : ''}
                  {users.length.toLocaleString()} {users.length === 1 ? 'account' : 'accounts'}
                </span>
              }
              columns={columns}
              empty={query ? 'No accounts match this search.' : 'No accounts yet.'}
              rows={visible.map((u) => ({
                key: u.id,
                cells: {
                  person: (
                    <>
                      <Link className="directory-record-link" href={hrefFor(u.id)} prefetch={false}>
                        <span>{u.displayName ?? u.email}</span>
                        {u.displayName ? <span className="muted small">{u.email}</span> : null}
                      </Link>
                      {u.id === user.id ? <span className="badge directory-self">You</span> : null}
                    </>
                  ),
                  role: ROLE_LABEL[u.role] ?? u.role,
                  shops: shopsOf(u, shops),
                  state: stateOf(u),
                  sessions: u.activeSessions,
                  lastLogin: u.lastLoginAt ? (
                    <time dateTime={u.lastLoginAt.toISOString()}>
                      {formatDayOf(u.lastLoginAt, business.timezone)}
                    </time>
                  ) : (
                    <span className="muted">Never</span>
                  ),
                },
              }))}
            />
          </>
        )}
      </main>
    </AppShell>
  );
}
