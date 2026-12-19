import { PRODUCT_MARK, PRODUCT_NAME } from '@/lib/branding';

/**
 * A quiet credit for the software, at the foot of the rail and the sign-in
 * page. The business's own name and logo lead everywhere; this only says what
 * the books are kept in.
 */
export function PoweredBy() {
  return (
    <p className="powered-by">
      {/* A plain img: a fixed 32px file from public/, nothing to optimise. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={PRODUCT_MARK.tab} alt="" aria-hidden="true" width={16} height={16} />
      <span>Powered by {PRODUCT_NAME}</span>
    </p>
  );
}
