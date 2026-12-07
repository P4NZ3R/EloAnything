import type { Tier } from '../lib/tiers';

export function TierBadge({ tier }: { tier: Tier }) {
  return <span className={`tier tier--${tier}`}>{tier}</span>;
}
