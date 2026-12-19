import type { BusinessSettings } from '@/lib/settings/options';

/**
 * The business's mark beside its name: its logo if the owner uploaded one,
 * otherwise its initial in the accent's frame.
 */
export function BrandMark({
  business,
  size = 'rail',
}: {
  business: Pick<BusinessSettings, 'name' | 'logoId'>;
  size?: 'rail' | 'auth';
}) {
  if (business.logoId !== null) {
    return (
      // A plain img: the logo is served by the app itself, already small, and
      // next/image would add an optimiser the standalone build has no use for.
      // eslint-disable-next-line @next/next/no-img-element
      <img
        className={`brand-logo brand-logo-${size}`}
        src={`/api/logo?v=${business.logoId}`}
        alt=""
        aria-hidden="true"
      />
    );
  }
  return (
    <span
      className="brand-mark"
      data-initial={Array.from(business.name.trim())[0]?.toUpperCase() ?? 'D'}
      aria-hidden="true"
    />
  );
}
