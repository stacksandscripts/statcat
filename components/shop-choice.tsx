import type { CSSProperties } from 'react';
import type { Shop } from '@/lib/shops/shops';

/**
 * "Which shop are you at?", asked after signing in and when changing shop.
 *
 * Set as a ledger: one ruled line per shop, numbered, its colour drawn down
 * the line's left edge, the same colour the shop tag on every page wears
 * afterwards. A line per shop rather than a grid of boxes, so a long name has
 * the width to sit on one line and six shops read as a list, not a wall.
 *
 * None is chosen in advance, and the form cannot be sent without one: a
 * default would be picked by whoever is in a hurry, which is when an entry
 * lands in the wrong shop.
 */
export function ShopChoice({
  shops,
  disabled,
  exclude,
}: {
  shops: readonly Shop[];
  disabled?: boolean | undefined;
  exclude?: number | undefined;
}) {
  const offered = shops.filter((shop) => shop.id !== exclude);
  return (
    <fieldset className="shop-choice" disabled={disabled}>
      <legend>Which shop are you at?</legend>
      <ol className="shop-choice-options">
        {offered.map((shop, index) => (
          <li key={shop.id} style={{ '--line-index': index } as CSSProperties}>
            <label className="shop-choice-option" data-tone={shop.tone}>
              <input type="radio" name="shop" value={shop.id} required />
              <span className="shop-choice-number" aria-hidden="true">
                {String(index + 1).padStart(2, '0')}
              </span>
              <span className="shop-choice-name">{shop.name}</span>
              {shop.retired ? <span className="shop-choice-note">Retired</span> : null}
              <span className="shop-choice-mark" aria-hidden="true" />
            </label>
          </li>
        ))}
      </ol>
    </fieldset>
  );
}
