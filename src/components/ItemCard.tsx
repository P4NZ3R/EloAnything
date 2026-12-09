import type { Item } from '../lib/types';
import { Poster } from './Poster';

export interface Reveal {
  score: number;
  delta: number; // signed
}

interface Props {
  item: Item;
  side: 'left' | 'right';
  disabled: boolean;
  reveal: Reveal | null;
  onPick: () => void;
}

export function ItemCard({ item, side, disabled, reveal, onPick }: Props) {
  const state = reveal ? (reveal.delta > 0 ? 'won' : 'lost') : 'idle';

  return (
    <button
      type="button"
      className={`card card--${state}`}
      onClick={onPick}
      disabled={disabled}
      aria-label={`Vote for ${item.title}`}
      aria-keyshortcuts={side === 'left' ? 'ArrowLeft' : 'ArrowRight'}
    >
      <div className="card__media">
        <Poster title={item.title} imageUrl={item.image_url} />
        {reveal && (
          <div className="card__reveal">
            <span className={`delta ${reveal.delta > 0 ? 'delta--up' : 'delta--down'}`}>
              {reveal.delta > 0 ? '+' : '−'}
              {Math.abs(reveal.delta)}
            </span>
            <span className="card__score">{reveal.score}</span>
          </div>
        )}
      </div>
      <div className="card__body">
        <span className="card__title">{item.title}</span>
        {item.subtitle && <span className="card__subtitle">{item.subtitle}</span>}
      </div>
    </button>
  );
}
