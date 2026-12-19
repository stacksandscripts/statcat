'use client';

import { createContext, useContext } from 'react';
import { SHOP_FIELD } from '@/lib/shops/field';
import { withShop } from '@/lib/shops/label';

/**
 * Which shop the page was rendered for, for the forms on it.
 *
 * Provided once by the shell, so a form only has to include a ShopField,
 * and the action compares it with the session's shop before writing (see
 * lib/shops/current.ts). The name is there for the buttons and messages that
 * say where an entry is going; it is null while there is only one shop.
 */
interface ShopContextValue {
  readonly id: number;
  readonly name: string | null;
}

const ShopContext = createContext<ShopContextValue | null>(null);

export function ShopProvider({
  shopId,
  shopName,
  children,
}: {
  shopId: number;
  shopName: string | null;
  children: React.ReactNode;
}) {
  return (
    <ShopContext.Provider value={{ id: shopId, name: shopName }}>{children}</ShopContext.Provider>
  );
}

export function ShopField() {
  const shop = useContext(ShopContext);
  return <input type="hidden" name={SHOP_FIELD} value={shop?.id ?? ''} />;
}

/** The shop's name, to say where an entry is going, or null with one shop. */
export function useShopName(): string | null {
  return useContext(ShopContext)?.name ?? null;
}

/** A button's label naming the shop it saves to: "Record revenue at South". */
export function useShopLabel(): (label: string) => string {
  const name = useShopName();
  return (label) => withShop(label, name);
}
