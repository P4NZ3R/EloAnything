// Image URL to load for a poster at a given size.
// TVmaze full-size posters ("original_untouched") average ~600 kB (up to 2 MB), so:
//   small (list thumbnails): TVmaze's own 210x295 "medium_portrait" copy (~20 kB);
//   large (vote cards, item page): a 500px-wide WebP from the free wsrv.nl image proxy (~50-120 kB),
//   with the original as fallback if the proxy fails (see Poster).
// Wikipedia URLs are already ~500px and are used as they are. Nothing is stored or served by us.
const TVMAZE_ORIGINAL = /^https:\/\/static\.tvmaze\.com\/uploads\/images\/original_untouched\//;

export type PosterSize = 'small' | 'large';

export function posterSrc(url: string, size: PosterSize): string {
  if (!TVMAZE_ORIGINAL.test(url)) return url;
  if (size === 'small') return url.replace('/original_untouched/', '/medium_portrait/');
  return `https://wsrv.nl/?url=${encodeURIComponent(url)}&w=500&output=webp&q=80`;
}
