import type { ItemInfo, VoteStats } from '../lib/types';

interface Props {
  /** from the vote of the current user: "winner" is always the item they picked */
  stats: VoteStats;
  winner: ItemInfo;
  loser: ItemInfo;
}

const pct = (n: number, of: number) => (of > 0 ? Math.round((n / of) * 100) : 0);

function Totals({ item, t }: { item: ItemInfo; t: VoteStats['winner'] }) {
  return (
    <li>
      <span className="duel-stats__name">{item.title}</span>
      <span>
        {t.matches} match{t.matches === 1 ? '' : 'es'} · {pct(t.wins, t.matches)}% won
      </span>
    </li>
  );
}

/** After a vote: how everyone voted on this exact duel, and both items' overall record. */
export function DuelStats({ stats, winner, loser }: Props) {
  const share = pct(stats.pair_winner_votes, stats.pair_votes);
  const others = stats.pair_votes - 1;
  const agree = stats.pair_winner_votes - 1;

  return (
    <div className="duel-stats">
      {others > 0 ? (
        <>
          <p className="duel-stats__split">
            <strong>{share}%</strong> picked {winner.title} over {loser.title}
            <small>
              {' '}
              · {stats.pair_votes} votes · {agree} of {others} other{others === 1 ? '' : 's'} agree with you
            </small>
          </p>
          <div className="duel-stats__bar" aria-hidden>
            <span style={{ width: `${share}%` }} />
          </div>
        </>
      ) : (
        <p className="duel-stats__split">You're the first to vote this duel.</p>
      )}
      {stats.group_picks && stats.group_picks.length > 0 && (
        <p className="duel-stats__group">
          {stats.group_picks.map((g, i) => (
            <span key={i} className={g.pick === winner.id ? 'agree' : 'disagree'}>
              {g.name} picked {g.pick === winner.id ? winner.title : loser.title}
            </span>
          ))}
        </p>
      )}
      <ul className="duel-stats__totals">
        <Totals item={winner} t={stats.winner} />
        <Totals item={loser} t={stats.loser} />
      </ul>
    </div>
  );
}
