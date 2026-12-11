# TODO

## Current batch (agreed 2026-12-10, build in this order, deploy together)

1. **Friend profiles** – click a fellow group member: their tier list, items seen in common with the score difference,
   suggestions (items they rate high that you have not voted), taste match %. No privacy switch.
2. **Coins** – +100 for the first daily set completed each UTC day (any category, once a day) and +5 for every 10
   votes (no daily cap). Coin log = source of truth, awarded server-side. Spending: see below, later.
3. **Categories** – top-level "Movies & TV" (Films, Series) and "Games" (Video games, Board games). Parents are
   containers only. Game covers from Wikipedia (lead image, infobox fallback). Starting list: top ~200 games from
   Steam + Wikipedia. `/suggest` accepts video games and board games.

4. **Daily "which have you seen?" grid** – first visit of each UTC day per category: up to 100 unanswered items
   (today's daily duel items first); ticked = seen, rest = not seen; votes use only seen items. +50 coins for the
   first grid of the day. "Later", "Show me 100 more" when out of pairs, "Review what you've seen" on Account.
   First-visit category picker (changeable on Account). "Add your email" nudge for guests after 20 votes.
   Categories load from the database (add / hide with SQL, no deploy). Games say "Not played".

## Later: ways to spend coins (pick some)

- [ ] **Streak freeze** – protects the streak for one missed day.
- [ ] **Predictions** – bet coins on which item wins today's community split, or which item climbs tomorrow
      (only on stats hidden before voting).
- [ ] **Extra suggestions** – more than 5 item requests a day.
- [ ] **Cosmetics** – name colour, badge, emoji avatar, site theme shown in groups.
- [ ] **Group perks** – more members per group, a group colour.
- [ ] **Peek** – see a friend's pick on a duel before voting.
- Not planned: paying to boost an item into more matchups (would bend the rankings).

## Later: more friend / group features

- [ ] Same duel, different pick (duels where you and a friend disagreed).
- [ ] Group taste: consensus favourites, most divisive items, what the group loves that you have not seen.
- [ ] Friend stats: streak, total votes, favourite category.
- [ ] Mixed leaderboard for a parent category (e.g. any film vs any series).
