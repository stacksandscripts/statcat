/**
 * The features a business has switched on, as pages and
 * actions ask about them.
 *
 * A switched-off feature's pages answer 404, not just a hidden link, and its
 * actions refuse. The database refuses its new entries all the same (SC033),
 * so a request that skips the page gets nowhere either.
 */
import { notFound } from 'next/navigation';
import { getBusinessSettings } from '@/lib/settings/business';
import { FEATURE_OFF_MESSAGE, type FeatureKey, type Features } from '@/lib/settings/options';

/** The business's features, read with the settings once per request. */
export async function getFeatures(): Promise<Features> {
  return (await getBusinessSettings()).features;
}

/** For a page: a 404 when the feature is switched off. */
export async function requireFeature(feature: FeatureKey): Promise<void> {
  if (!(await getFeatures())[feature]) notFound();
}

/** For an action: the refusal to answer with, or null when the feature is on. */
export async function featureRefusal(
  feature: FeatureKey,
): Promise<{ readonly error: string } | null> {
  return (await getFeatures())[feature] ? null : { error: FEATURE_OFF_MESSAGE };
}
