import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import type { Category } from '../lib/categories';
import type { Setup } from '../lib/types';
import { useCoins } from './CoinBadge';
import { SetupGrid } from './SetupGrid';

export interface GateState {
  /** "Show me 100 more": opens the grid with the next unanswered items */
  more: () => void;
  /** true once "more" found nothing left to answer */
  noMore: boolean;
  /** changes after every grid, so the page below reloads its duels */
  round: number;
}

/**
 * The daily "which have you seen?" grid in front of the Vote and Daily pages: shown on the first visit of the UTC
 * day while there are unanswered items. review = the Account page's "Review what you've seen".
 */
export function SetupGate({
  category,
  review = false,
  children,
}: {
  category: Category;
  review?: boolean;
  children: (gate: GateState) => ReactNode;
}) {
  const coins = useCoins();
  const navigate = useNavigate();
  /** undefined = loading; null = nothing to ask */
  const [setup, setSetup] = useState<Setup | null | undefined>(undefined);
  const [noMore, setNoMore] = useState(false);
  const [round, setRound] = useState(0);

  useEffect(() => {
    let stale = false;
    (review ? api.reviewSetup(category.slug) : api.getSetup(category.slug)).then(
      (s) => !stale && setSetup(s),
      () => !stale && setSetup(null),
    );
    return () => {
      stale = true;
    };
  }, [category, review]);

  const more = useCallback(() => {
    setSetup(undefined);
    api.getSetup(category.slug, true).then(
      (s) => {
        setNoMore(!s);
        setSetup(s);
      },
      () => setSetup(null),
    );
  }, [category]);

  if (setup === undefined) return <section className="vote" aria-busy="true" />;
  if (setup) {
    return (
      <SetupGrid
        category={category}
        setup={setup}
        reward={coins && !coins.setup_claimed ? coins.setup_amount : null}
        onDone={() => {
          if (review) return navigate('/account');
          setSetup(null);
          setRound((r) => r + 1);
        }}
      />
    );
  }
  return <>{children({ more, noMore, round })}</>;
}
