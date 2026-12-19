'use client';

import Link from 'next/link';
import { isEntryKind, KIND_NAME } from '@/lib/corrections/kinds';
import { useShopName } from './shop-field';

/**
 * Shown where a corrected or voided entry lives, on arrival from its
 * correction page. A correction is usually made while going through a day, so
 * the admin is brought back to it rather than to the log; the change and its
 * reason are one tap away there.
 */
export function CorrectionNotice({
  done,
  entry,
}: {
  done?: string | undefined;
  entry?: string | undefined;
}) {
  const shopName = useShopName();
  if ((done !== 'corrected' && done !== 'voided') || !isEntryKind(entry)) return null;
  const what = KIND_NAME[entry];
  return (
    <p className="notice" role="status">
      {what.charAt(0).toUpperCase() + what.slice(1)} {done}
      {shopName ? ` at ${shopName}` : ''}.{' '}
      <Link href="/corrections">See the change and its reason in Corrections</Link>
    </p>
  );
}
