'use client';

import { createContext, useContext } from 'react';
import type { BusinessFormat, ClientBusiness } from '@/lib/settings/options';

/**
 * How the business writes money and weights, for client components.
 *
 * Provided once by the shell from the saved settings. There is deliberately
 * no default: a form rendered without it would print dollars and 28 g ounces
 * whatever the business uses, so it fails instead.
 */
const BusinessFormatContext = createContext<ClientBusiness | null>(null);

export function BusinessFormatProvider({
  business,
  children,
}: {
  business: ClientBusiness;
  children: React.ReactNode;
}) {
  return (
    <BusinessFormatContext.Provider value={business}>{children}</BusinessFormatContext.Provider>
  );
}

function useBusiness(): ClientBusiness {
  const business = useContext(BusinessFormatContext);
  if (!business) throw new Error('This form needs the shell’s BusinessFormatProvider.');
  return business;
}

export function useBusinessFormat(): BusinessFormat {
  return useBusiness();
}

/** The business's full name, as the shell shows it. */
export function useBusinessName(): string {
  return useBusiness().name;
}
