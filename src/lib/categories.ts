export interface Category {
  slug: string;
  name: string;
  question: string;
  /** "Not seen" / "Not played": the verb for having experienced an item of this category. */
  seenWord: string;
  /** Slug of the parent category; undefined for top-level categories. */
  parent?: string;
  /** Only groups subcategories: no items, no voting, no ranking (the UI opens its first subcategory). */
  container?: boolean;
}

// The live list comes from public.categories at start-up (api.listCategories, see main.tsx), so categories are
// added / renamed / hidden with SQL only. This bundled copy is used by demo mode and if that request fails.
// Every category with items is its own voting pool with its own ELO ranking; a container only groups subcategories.
const BUNDLED: Category[] = [
  { slug: 'movies-tv', name: 'Movies & TV', question: '', seenWord: 'seen', container: true },
  { slug: 'films', name: 'Films', question: 'Which film is better?', seenWord: 'seen', parent: 'movies-tv' },
  { slug: 'series', name: 'TV Series', question: 'Which series is better?', seenWord: 'seen', parent: 'movies-tv' },
  { slug: 'games', name: 'Games', question: '', seenWord: 'played', container: true },
  { slug: 'videogames', name: 'Video games', question: 'Which video game is better?', seenWord: 'played', parent: 'games' },
  { slug: 'boardgames', name: 'Board games', question: 'Which board game is better?', seenWord: 'played', parent: 'games' },
];

export let CATEGORIES: Category[] = BUNDLED;
/** Categories with items (everything but containers). */
export let VOTABLE_CATEGORIES: Category[] = BUNDLED.filter((c) => !c.container);

/** Replace the list (called once at start-up with the rows from the database). */
export function setCategories(list: Category[]) {
  if (list.length === 0) return;
  CATEGORIES = list;
  VOTABLE_CATEGORIES = list.filter((c) => !c.container);
}

// ---- which categories this browser shows (the user's choice; first-visit picker + Account page) ----
const HIDDEN_KEY = 'eloanything.hiddenCategories';

export function hiddenByUser(): string[] | null {
  const raw = localStorage.getItem(HIDDEN_KEY);
  return raw === null ? null : (JSON.parse(raw) as string[]);
}

/** null = never chosen (the first-visit picker shows). */
export function setHiddenByUser(slugs: string[]) {
  localStorage.setItem(HIDDEN_KEY, JSON.stringify(slugs));
}

function shown(c: Category): boolean {
  if (c.container) return CATEGORIES.some((s) => s.parent === c.slug && shown(s));
  return !(hiddenByUser() ?? []).includes(c.slug);
}

/** The votable categories this browser shows (all of them if the user hid everything). */
export function shownCategories(): Category[] {
  const list = VOTABLE_CATEGORIES.filter(shown);
  return list.length ? list : VOTABLE_CATEGORIES;
}

export function defaultCategory(): Category {
  return shownCategories()[0] ?? BUNDLED[1];
}

/** The category to open for a slug: a container opens its first shown subcategory. */
export function votableCategory(category: Category): Category {
  return category.container
    ? (subcategoriesOf(category.slug).find((c) => !c.container) ?? defaultCategory())
    : category;
}

/** The name inside a sentence: "films", "video games", but "TV Series" keeps its capitals. */
export function lowerName(c: Category): string {
  return /^[A-Z][a-z]/.test(c.name) ? c.name[0].toLowerCase() + c.name.slice(1) : c.name;
}

export function findCategory(slug: string | undefined): Category | undefined {
  return CATEGORIES.find((c) => c.slug === slug);
}

/** Top-level tabs (only those with something shown). */
export function topCategories(): Category[] {
  return CATEGORIES.filter((c) => !c.parent && shown(c));
}

export function subcategoriesOf(slug: string): Category[] {
  return CATEGORIES.filter((c) => c.parent === slug && shown(c));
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
