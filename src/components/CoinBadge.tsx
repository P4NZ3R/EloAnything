import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { onCoins } from '../lib/events';
import type { Coins } from '../lib/types';

// one request per page load, shared by every component that shows coins
let latest: Coins | null = null;
let loading: Promise<Coins | null> | null = null;
onCoins((c) => {
  latest = c;
});

/** Shared coin state: loaded once, then updated by every vote's answer (no polling). */
export function useCoins(): Coins | null {
  const [coins, setCoins] = useState<Coins | null>(latest);
  useEffect(() => {
    if (!latest) {
      loading ??= api.getCoins().catch(() => null);
      loading.then((c) => {
        if (c && !latest) latest = c;
        setCoins(latest);
      });
    }
    return onCoins(setCoins);
  }, []);
  return coins;
}

/** Coin balance in the header, with a short "+5" / "+100" pop when coins are earned. */
export function CoinBadge() {
  const coins = useCoins();
  const last = useRef<number | null>(null);
  const [gain, setGain] = useState<{ n: number; key: number } | null>(null);

  useEffect(() => {
    if (!coins) return;
    if (last.current !== null && coins.balance > last.current) {
      setGain({ n: coins.balance - last.current, key: Date.now() });
    }
    last.current = coins.balance;
  }, [coins]);

  useEffect(() => {
    if (!gain) return;
    const t = setTimeout(() => setGain(null), 1800);
    return () => clearTimeout(t);
  }, [gain]);

  if (!coins) return null;
  return (
    <span className="coins" title={`${coins.balance} coins`}>
      <span aria-hidden>🪙</span>
      {coins.balance.toLocaleString()}
      {gain && (
        <span key={gain.key} className="coins__gain" aria-live="polite">
          +{gain.n}
        </span>
      )}
    </span>
  );
}

/** Account page: balance, how to earn, what is coming. */
export function CoinsPanel() {
  const coins = useCoins();
  if (!coins) return null;
  return (
    <div className="panel coins-panel" id="coins">
      <div className="panel__row">
        <p>
          <strong>Coins</strong>
        </p>
        <span className="coins coins--big">
          <span aria-hidden>🪙</span>
          {coins.balance.toLocaleString()}
        </span>
      </div>
      <ul className="coins-panel__rules">
        <li>
          <strong>+{coins.daily_amount}</strong> for your first daily set each day{' '}
          <small>{coins.daily_claimed ? '· done today ✓' : '· not yet today'}</small>
        </li>
        <li>
          <strong>+{coins.votes_amount}</strong> every {coins.votes_step} votes{' '}
          <small>
            · {coins.votes_to_bonus} vote{coins.votes_to_bonus === 1 ? '' : 's'} to go
          </small>
        </li>
      </ul>
      <p className="form-note">Ways to spend them are coming soon.</p>
    </div>
  );
}
