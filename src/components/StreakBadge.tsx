import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { onStreak } from '../lib/events';
import type { Streak } from '../lib/types';

/** Flame + current daily streak; loaded once, then updated by the Daily page (no polling). */
export function StreakBadge() {
  const [streak, setStreak] = useState<Streak | null>(null);

  useEffect(() => {
    api.getStreak().then(setStreak, () => {});
    return onStreak(setStreak);
  }, []);

  if (!streak || streak.current === 0) return null;
  return (
    <span
      className={`streak${streak.today_done ? '' : ' streak--pending'}`}
      title={streak.today_done ? `${streak.current}-day streak` : `${streak.current}-day streak: finish today's duels to keep it`}
    >
      🔥{streak.current}
    </span>
  );
}
