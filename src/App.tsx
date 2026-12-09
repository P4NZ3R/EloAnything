import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { api } from './lib/api';
import { DEFAULT_CATEGORY, findCategory, rootOf, subcategoriesOf, topCategories } from './lib/categories';
import { AccountPage } from './pages/AccountPage';
import { RankingPage } from './pages/RankingPage';
import { VotePage } from './pages/VotePage';

export function App() {
  const { pathname } = useLocation();
  const [, page, pathSlug] = pathname.split('/');
  const current = findCategory(pathSlug) ?? DEFAULT_CATEGORY;
  const slug = current.slug;
  const root = rootOf(current);
  const subs = subcategoriesOf(root.slug);
  const showTabs = page === 'vote' || page === 'ranking';

  return (
    <div className="app">
      <header className="topbar">
        <NavLink to="/" className="brand">
          Elo<span>Anything</span>
        </NavLink>
        <nav>
          <NavLink to={`/vote/${slug}`}>Vote</NavLink>
          <NavLink to={`/ranking/${slug}`}>Ranking</NavLink>
          <NavLink to="/account">Account</NavLink>
        </nav>
      </header>

      {showTabs && (
        <>
          <nav className="categories" aria-label="Categories">
            {topCategories().map((c) => (
              <NavLink key={c.slug} to={`/${page}/${c.slug}`} className={c.slug === root.slug ? 'active' : undefined}>
                {c.name}
              </NavLink>
            ))}
          </nav>
          {subs.length > 0 && (
            <nav className="categories categories--sub" aria-label={`${root.name} subcategories`}>
              <NavLink to={`/${page}/${root.slug}`} end>
                All {root.name}
              </NavLink>
              {subs.map((c) => (
                <NavLink key={c.slug} to={`/${page}/${c.slug}`}>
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
        <Routes>
          <Route path="/" element={<Navigate to={`/vote/${DEFAULT_CATEGORY.slug}`} replace />} />
          <Route path="/vote/:category" element={<VotePage />} />
          <Route path="/ranking/:category" element={<RankingPage />} />
          <Route path="/account" element={<AccountPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>

      <footer className="footer">
        Data from <a href="https://www.wikidata.org" target="_blank" rel="noreferrer">Wikidata</a>, posters via{' '}
        <a href="https://en.wikipedia.org" target="_blank" rel="noreferrer">Wikipedia</a>. Posters are the property of their
        respective owners.
      </footer>
    </div>
  );
}
