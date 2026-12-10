export interface Category {
  slug: string;
  name: string;
  question: string;
  /** Slug of the parent category; undefined for top-level categories. */
  parent?: string;
  /** Only groups subcategories: no items, no voting, no ranking (the UI opens its first subcategory). */
  container?: boolean;
}

// Mirrors the rows of public.categories. Add new subjects here and in a migration.
// Every category (top-level or sub) is its own voting pool with its own ELO ranking.
// A subcategory is listed under its parent: { slug: 'anime', name: 'Anime', parent: 'series', ... }.
// A container (is_container in SQL) only groups its subcategories.
export const CATEGORIES: Category[] = [
  { slug: 'movies-tv', name: 'Movies & TV', question: '', container: true },
  { slug: 'films', name: 'Films', question: 'Which film is better?', parent: 'movies-tv' },
  { slug: 'series', name: 'TV Series', question: 'Which series is better?', parent: 'movies-tv' },
  { slug: 'games', name: 'Games', question: '', container: true },
  { slug: 'videogames', name: 'Video games', question: 'Which video game is better?', parent: 'games' },
  { slug: 'boardgames', name: 'Board games', question: 'Which board game is better?', parent: 'games' },
];

/** Categories with items (everything but containers). */
export const VOTABLE_CATEGORIES = CATEGORIES.filter((c) => !c.container);

export const DEFAULT_CATEGORY = VOTABLE_CATEGORIES[0];

/** The category to open for a slug: a container opens its first subcategory. */
export function votableCategory(category: Category): Category {
  return category.container ? (subcategoriesOf(category.slug).find((c) => !c.container) ?? DEFAULT_CATEGORY) : category;
}

export function findCategory(slug: string | undefined): Category | undefined {
  return CATEGORIES.find((c) => c.slug === slug);
}

export function topCategories(): Category[] {
  return CATEGORIES.filter((c) => !c.parent);
}

export function subcategoriesOf(slug: string): Category[] {
  return CATEGORIES.filter((c) => c.parent === slug);
}

/** The top-level category a category belongs to (itself when top-level). */
export function rootOf(category: Category): Category {
  let c = category;
  while (c.parent) {
    const p = findCategory(c.parent);
    if (!p) break;
    c = p;
  }
  return c;
}
