// Item requests (migration 20261209000008). wiki_fetch() is replaced by canned Wikidata / Wikipedia answers.
import { beforeEach, describe, expect, test } from 'vitest';
import { KIND_CASES } from '../../src/lib/kindCases';
import { asUser, createDb, type Db } from './db';

const ACCOUNT = '00000000-0000-0000-0000-0000000000b1';
const GUEST = '00000000-0000-0000-0000-0000000000a1';

const entity = (qid: string, label: string, wikiPath: string | null, claims: Record<string, string[]> = {}) => ({
  entities: {
    [qid]: {
      id: qid,
      labels: { en: { value: label } },
      sitelinks: wikiPath ? { enwiki: { title: decodeURIComponent(wikiPath).replace(/_/g, ' '), url: `https://en.wikipedia.org/wiki/${wikiPath}` } } : {},
      claims: Object.fromEntries(Object.entries(claims).map(([p, times]) =>
        [p, times.map((t) => ({ mainsnak: { datavalue: { value: t.startsWith('+') ? { time: t } : t } } }))])),
    },
  },
});
const page = (description: string, thumb: string | null) => ({
  query: { pages: [{ description, ...(thumb ? { thumbnail: { source: `${thumb}?x=1` } } : {}) }] },
});

const FIXTURES: [string, unknown][] = [
  // a film
  ['ids=Q1001', entity('Q1001', 'Romeo + Juliet', 'Romeo_%2B_Juliet', { P577: ['+1996-11-01T00:00:00Z', '+1997-01-01T00:00:00Z'] })],
  ['titles=Romeo_%2B_Juliet', page('1996 film by Baz Luhrmann', 'https://upload.wikimedia.org/r.jpg')],
  // a TV series: year from P580
  ['ids=Q1002', entity('Q1002', 'Some Show', 'Some_Show_(TV_series)', { P580: ['+2015-04-01T00:00:00Z'], P577: ['+2014-01-01T00:00:00Z'], P8600: ['4242'] })],
  ['titles=Some_Show_(TV_series)', page('American television series', 'https://upload.wikimedia.org/logo.png')],
  ['api.tvmaze.com/shows/4242', { id: 4242, image: { original: 'https://static.tvmaze.com/uploads/images/original_untouched/1/42.jpg' } }],
  // a series TVmaze does not know: keeps the Wikipedia image
  ['ids=Q1008', entity('Q1008', 'Other Show', 'Other_Show', { P8600: ['999'] })],
  ['titles=Other_Show', page('British sitcom', 'https://upload.wikimedia.org/o.jpg')],
  // games go to their subcategory
  ['ids=Q1009', entity('Q1009', 'Some Quest', 'Some_Quest', { P577: ['+2017-03-03T00:00:00Z'] })],
  ['titles=Some_Quest', page('2017 action role-playing game', 'https://upload.wikimedia.org/q.jpg')],
  ['ids=Q1010', entity('Q1010', 'Settlers Island', 'Settlers_Island', { P577: ['+1995-01-01T00:00:00Z'] })],
  ['titles=Settlers_Island', page('Multi-player competitive board game', 'https://upload.wikimedia.org/b.jpg')],
  ['ids=Q1011', entity('Q1011', 'Game Studio X', 'Game_Studio_X')],
  ['titles=Game_Studio_X', page('Japanese video game developer', null)],
  // a novel
  ['ids=Q1003', entity('Q1003', 'A Book', 'A_Book')],
  ['titles=A_Book', page('1950 novel by someone', null)],
  // no English article
  ['ids=Q1004', entity('Q1004', 'Local film', null)],
  // a franchise
  ['ids=Q1005', entity('Q1005', 'Big Saga', 'Big_Saga')],
  ['titles=Big_Saga', page('American film series', null)],
  // a person described like one
  ['ids=Q1006', entity('Q1006', 'Toshio Suzuki', 'Toshio_Suzuki')],
  ['titles=Toshio_Suzuki', page('Japanese film producer (born 1948)', null)],
  // a person whose description looks like a film: Wikidata says human (P31 = Q5)
  ['ids=Q1007', { entities: { Q1007: { id: 'Q1007', labels: { en: { value: 'Someone' } },
    sitelinks: { enwiki: { title: 'Someone', url: 'https://en.wikipedia.org/wiki/Someone' } },
    claims: { P31: [{ mainsnak: { datavalue: { value: { id: 'Q5' } } } }] } } } }],
  ['titles=Someone', page('2010 film', null)],
];

async function setup() {
  const db = await createDb();
  await db.exec(`insert into auth.users (id, is_anonymous) values ('${ACCOUNT}', false), ('${GUEST}', true);
                 create table test_wiki (pattern text, body jsonb);`);
  for (const [pattern, body] of FIXTURES) await db.query('insert into test_wiki values ($1, $2)', [pattern, JSON.stringify(body)]);
  await db.exec(`
    create or replace function public.wiki_fetch(p_url text) returns jsonb language sql as $$
      select coalesce((select body from test_wiki where p_url like '%' || pattern || '%' limit 1),
                      '{"entities": {}}'::jsonb)
    $$;
    insert into items (category_id, title, external_id) select id, 'Already here', 'Q9' from categories where slug = 'films';`);
  return db;
}

const request = (db: Db, user: string, qid: string) =>
  asUser(db, user, async (tx) =>
    (await tx.query<{ r: { status: string; title?: string; subtitle?: string; category?: string; reason?: string } }>(
      'select request_item($1) as r', [qid])).rows[0].r);

describe('item requests', () => {
  let db: Db;
  beforeEach(async () => {
    db = await setup();
  });

  test('a valid film is added with title, year and poster, and starts unranked at 1000', async () => {
    expect(await request(db, ACCOUNT, ' q1001 ')).toEqual({ status: 'added', title: 'Romeo + Juliet', subtitle: '1996', category: 'films' });
    const { rows } = await db.query(`select title, subtitle, image_url, score, matches, rank from item_rankings where id =
                                       (select id from items where external_id = 'Q1001')`);
    expect(rows).toEqual([{ title: 'Romeo + Juliet', subtitle: '1996', image_url: 'https://upload.wikimedia.org/r.jpg',
      score: 1000, matches: 0, rank: null }]);
  });

  test('a TV series goes to series with its start year', async () => {
    expect(await request(db, ACCOUNT, 'Q1002')).toMatchObject({ status: 'added', subtitle: '2015', category: 'series' });
  });

  test('video games and board games go to their subcategory; game companies are rejected', async () => {
    expect(await request(db, ACCOUNT, 'Q1009')).toMatchObject({ status: 'added', subtitle: '2017', category: 'videogames' });
    expect(await request(db, ACCOUNT, 'Q1010')).toMatchObject({ status: 'added', subtitle: '1995', category: 'boardgames' });
    expect(await request(db, ACCOUNT, 'Q1011')).toMatchObject({ status: 'rejected' });
    const { rows } = await db.query(`select c.slug, i.image_url from items i join categories c on c.id = i.category_id
                                      where i.external_id in ('Q1009', 'Q1010') order by 1`);
    expect(rows).toEqual([{ slug: 'boardgames', image_url: 'https://upload.wikimedia.org/b.jpg' },
                          { slug: 'videogames', image_url: 'https://upload.wikimedia.org/q.jpg' }]);
  });

  test('container categories hold no items', async () => {
    await expect(db.exec(`insert into items (category_id, title, external_id)
                           select id, 'Nope', 'Q55' from categories where slug = 'games'`)).rejects.toThrow(/subcategory/);
    const { rows } = await db.query(`select c.slug, p.slug as parent from categories c left join categories p on p.id = c.parent_id
                                      order by c.is_container desc, p.slug nulls first, c.sort_order`);
    expect(rows).toEqual([
      { slug: 'movies-tv', parent: null }, { slug: 'games', parent: null },
      { slug: 'videogames', parent: 'games' }, { slug: 'boardgames', parent: 'games' },
      { slug: 'films', parent: 'movies-tv' }, { slug: 'series', parent: 'movies-tv' },
    ]);
  });

  test('series posters come from TVmaze (Wikidata P8600), else Wikipedia', async () => {
    await request(db, ACCOUNT, 'Q1002');
    await request(db, ACCOUNT, 'Q1008');
    const { rows } = await db.query(`select external_id, image_url from items where external_id in ('Q1002', 'Q1008') order by 1`);
    expect(rows).toEqual([
      { external_id: 'Q1002', image_url: 'https://static.tvmaze.com/uploads/images/original_untouched/1/42.jpg' },
      { external_id: 'Q1008', image_url: 'https://upload.wikimedia.org/o.jpg' },
    ]);
  });

  test('rejected: not film/series, no English article, franchise, unknown id; duplicates are reported', async () => {
    expect(await request(db, ACCOUNT, 'Q1003')).toMatchObject({ status: 'rejected', reason: expect.stringMatching(/novel/) });
    expect(await request(db, ACCOUNT, 'Q1004')).toMatchObject({ status: 'rejected', reason: expect.stringMatching(/English Wikipedia/) });
    expect(await request(db, ACCOUNT, 'Q1005')).toMatchObject({ status: 'rejected' });
    expect(await request(db, ACCOUNT, 'Q7777')).toMatchObject({ status: 'rejected', reason: 'Not found on Wikidata' });
    expect(await request(db, ACCOUNT, 'Q9')).toEqual({ status: 'duplicate', title: 'Already here', category: 'films' });
    expect((await db.query(`select 1 from items where external_id in ('Q1003', 'Q1004', 'Q1005', 'Q7777')`)).rows).toHaveLength(0);
    expect((await db.query('select status from item_requests order by id')).rows.map((r) => (r as { status: string }).status))
      .toEqual(['rejected', 'rejected', 'rejected', 'rejected', 'duplicate']);
  });

  test('guests cannot request; bad ids are refused; daily limit', async () => {
    await expect(request(db, GUEST, 'Q1001')).rejects.toThrow(/needs an account/);
    await expect(request(db, ACCOUNT, 'film')).rejects.toThrow(/Not a Wikidata id/);
    await db.exec(`update settings set value = 2 where key = 'item_requests_per_day'`);
    await request(db, ACCOUNT, 'Q1001');
    await request(db, ACCOUNT, 'Q1003');
    await expect(request(db, ACCOUNT, 'Q1002')).rejects.toThrow(/2 items per day/);
  });

  test('clients cannot call wiki_fetch or write requests directly', async () => {
    await expect(asUser(db, ACCOUNT, (tx) => tx.query(`select wiki_fetch('https://example.com')`))).rejects.toThrow();
    await expect(asUser(db, ACCOUNT, (tx) =>
      tx.query(`insert into item_requests (user_id, qid, status) values ($1, 'Q1', 'added')`, [ACCOUNT]))).rejects.toThrow();
  });

  test('people are rejected, by description or by Wikidata', async () => {
    const byDesc = await request(db, ACCOUNT, 'Q1006');
    expect(byDesc.status).toBe('rejected');
    const human = await request(db, ACCOUNT, 'Q1007');
    expect(human).toMatchObject({ status: 'rejected', reason: 'That is a person, not a film, series or game' });
    const { rows } = await db.query(`select 1 from items where external_id in ('Q1006', 'Q1007')`);
    expect(rows).toHaveLength(0);
  });

  test('wiki_kind mirrors kindFromDescription', async () => {
    for (const [desc, kind] of KIND_CASES) {
      const { rows } = await db.query<{ k: string | null }>('select wiki_kind($1) as k', [desc]);
      expect(rows[0].k, desc).toBe(kind);
    }
  });
});
