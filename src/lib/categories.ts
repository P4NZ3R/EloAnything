export interface Category {
  slug: string;
  name: string;
  question: string;
  /** Slug of the parent category; undefined for top-level categories. */
  parent?: string;
}

// Mirrors the rows of public.categories. Add new subjects here and in a migration.
// Every category (top-level or sub) is its own voting pool with its own ELO ranking.
// A subcategory is listed under its parent: { slug: 'anime', name: 'Anime', parent: 'series', ... }.
export const CATEGORIES: Category[] = [
  { slug: 'films', name: 'Films', question: 'Which film is better?' },
  { slug: 'series', name: 'TV Series', question: 'Which series is better?' },
];

export const DEFAULT_CATEGORY = CATEGORIES[0];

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
