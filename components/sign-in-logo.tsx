import { PRODUCT_LOGO, PRODUCT_NAME } from '@/lib/branding';

/**
 * Statcat's full logo, centred on the sign of the sign-in and forgotten-password
 * pages (the owner, 2026-12-05). The business's own uploaded logo, if any, still
 * shows beside its name below it.
 */
export function SignInLogo() {
  return (
    // A plain img: a fixed file from public/, nothing to optimise.
    // eslint-disable-next-line @next/next/no-img-element
    <img className="signin-logo" src={PRODUCT_LOGO} alt={PRODUCT_NAME} width={640} height={640} />
  );
}
