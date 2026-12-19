import { requireCapability } from '@/lib/auth/current';
import { AppShell } from '@/components/app-shell';

import { listOpenClosedPeriods } from '@/lib/revenue/mutations';
import { PeriodForms } from './period-forms';
import { currentShop } from '@/lib/shops/current';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Accounting periods' };

export default async function PeriodsPage() {
  // Administrators only. The database enforces the same rule independently.
  const user = await requireCapability('period:close', '/periods');
  const shopId = (await currentShop()).id;
  const periods = await listOpenClosedPeriods(user, shopId);

  return (
    <AppShell user={user}>
      <main className="page">
        <div className="page-head">
          <div>
            <p className="page-eyebrow">Admin</p>
            <h1>Accounting periods</h1>
            <p>
              Closing a period stops anyone changing entries dated inside it, administrators and the
              owner included. To correct one, reopen the period first; who reopened it, and when, is
              recorded.
            </p>
          </div>
        </div>

        <PeriodForms periods={periods} />
      </main>
    </AppShell>
  );
}
