'use client';

import { formatCents } from '@/lib/money';
import { useBusinessFormat } from './business-format';

/** Money is always right-aligned with tabular numerals so columns line up. */
export function Money({ cents, className = '' }: { cents: number; className?: string }) {
  return (
    <span className={`numeric ${className}`.trim()}>{formatCents(cents, useBusinessFormat())}</span>
  );
}

/** An amount as bare text, in the business's currency. */
export function MoneyText({ cents }: { cents: number }) {
  return <>{formatCents(cents, useBusinessFormat())}</>;
}
