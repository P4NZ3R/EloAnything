export interface Category {
  slug: string;
  name: string;
  question: string;
}

// Mirrors the rows of public.categories. Add new subjects here and in a migration.
export const CATEGORIES: Category[] = [
  { slug: 'films', name: 'Films', question: 'Which film is better?' },
  { slug: 'series', name: 'Series', question: 'Which series is better?' },
];

export const DEFAULT_CATEGORY = CATEGORIES[0];

export function findCategory(slug: string | undefined): Category | undefined {
  return CATEGORIES.find((c) => c.slug === slug);
}
