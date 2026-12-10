import { useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { api } from './lib/api';
import { CategoryPicker } from './components/CategoryPicker';
import { defaultCategory, findCategory, hiddenByUser, rootOf, subcategoriesOf, topCategories, votableCategory } from './lib/categories';
import { CoinBadge } from './components/CoinBadge';
import { StreakBadge } from './components/StreakBadge';
import { AccountPage } from './pages/AccountPage';
import { DailyPage } from './pages/DailyPage';
import { FriendPage } from './pages/FriendPage';
import { ItemPage } from './pages/ItemPage';
import { JoinPage } from './pages/JoinPage';
import { SuggestPage } from './pages/SuggestPage';
import { RankingPage } from './pages/RankingPage';
import { VotePage } from './pages/VotePage';

export function App() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  // first visit: pick the categories to show (stored in this browser)
  const [chosen, setChosen] = useState(() => hiddenByUser() !== null);
  const [, page, pathSlug] = pathname.split('/');
  const found = findCategory(pathSlug);
  const current = found ? votableCategory(found) : defaultCategory();
  const slug = current.slug;
  const root = rootOf(current);
  const subs = subcategoriesOf(root.slug);
  const showTabs = page === 'vote' || page === 'ranking' || page === 'daily';
  // keep the ranking's ?board= choice when switching category
  const keep = page === 'ranking' ? search : '';

  // a container (e.g. /vote/games) opens its first subcategory
  if (found?.container && showTabs && chosen) return <Navigate to={`/${page}/${current.slug}${search}`} replace />;
  const picking = !chosen && showTabs;

  return (
    <div className="app">
      <header className="topbar">
        <NavLink to="/" className="brand">
          Elo<span>Anything</span>
        </NavLink>
        <nav>
          <NavLink to={`/daily/${slug}`} className={({ isActive }) => `nav-daily${isActive ? ' active' : ''}`}>
            Daily <StreakBadge />
          </NavLink>
          <NavLink to={`/vote/${slug}`}>Vote</NavLink>
          <NavLink to={`/ranking/${slug}`}>Ranking</NavLink>
          <NavLink to="/account">
            Account <CoinBadge />
          </NavLink>
        </nav>
      </header>

      {showTabs && !picking && (
        <>
          <nav className="categories" aria-label="Categories">
            {topCategories().map((c) => (
              <NavLink
                key={c.slug}
                to={`/${page}/${votableCategory(c).slug}${keep}`}
                className={c.slug === root.slug ? 'active' : undefined}
              >
                {c.name}
              </NavLink>
            ))}
          </nav>
          {subs.length > 0 && (
            <nav className="categories categories--sub" aria-label={`${root.name} subcategories`}>
              {!root.container && (
                <NavLink to={`/${page}/${root.slug}${keep}`} end>
                  All {root.name}
                </NavLink>
              )}
              {subs.map((c) => (
                <NavLink key={c.slug} to={`/${page}/${c.slug}${keep}`}>
                  {c.name}
                </NavLink>
              ))}
            </nav>
          )}
        </>
      )}

      {api.mode === 'mock' && (
        <p className="banner">Demo mode: Supabase is not configured, votes are stored in this browser only.</p>
      )}

      <main>
        {picking ? (
          <CategoryPicker
            intro
            onSaved={() => {
              setChosen(true);
              navigate(`/${page}/${defaultCategory().slug}`, { replace: true });
            }}
          />
        ) : (
          <Routes>
            <Route path="/" element={<Navigate to={`/vote/${defaultCategory().slug}`} replace />} />
            <Route path="/vote/:category" element={<VotePage />} />
            <Route path="/ranking/:category" element={<RankingPage />} />
            <Route path="/daily/:category" element={<DailyPage />} />
            <Route path="/account" element={<AccountPage />} />
            <Route path="/join/:code" element={<JoinPage />} />
            <Route path="/suggest" element={<SuggestPage />} />
            <Route path="/item/:id" element={<ItemPage />} />
            <Route path="/friend/:id" element={<FriendPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        )}
      </main>

      <footer className="footer">
        Data from <a href="https://www.wikidata.org" target="_blank" rel="noreferrer">Wikidata</a>, posters via{' '}
        <a href="https://en.wikipedia.org" target="_blank" rel="noreferrer">Wikipedia</a>, series posters via{' '}
        <a href="https://www.tvmaze.com" target="_blank" rel="noreferrer">TVmaze</a> (CC BY-SA). Posters are the property of their
        respective owners.
      </footer>
    </div>
  );
}
