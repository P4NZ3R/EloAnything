import { useState, type CSSProperties } from 'react';
import { posterSrc, type PosterSize } from '../lib/posterUrl';

function hue(text: string): number {
  let h = 0;
  for (const ch of text) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

interface Props {
  title: string;
  imageUrl: string | null;
  className?: string;
  /** small = list thumbnails (loads a smaller copy where one exists) */
  size?: PosterSize;
}

/**
 * Item image, or a generated placeholder when there is none (or it fails to load).
 * Landscape images (TV title cards) are shown whole over a blurred copy instead of being cropped.
 * A resized copy that fails to load falls back to the original URL, then to the placeholder.
 */
export function Poster({ title, imageUrl, className = '', size = 'large' }: Props) {
  const [failed, setFailed] = useState<string[]>([]);
  const [wide, setWide] = useState(false);

  const src = imageUrl ? [posterSrc(imageUrl, size), imageUrl].find((u) => !failed.includes(u)) : undefined;
  if (src) {
    const img = (
      <img
        className={wide ? 'poster__img' : `poster ${className}`}
        src={src}
        alt={title}
        draggable={false}
        onError={() => setFailed((f) => [...f, src])}
        onLoad={(e) => setWide(e.currentTarget.naturalWidth > e.currentTarget.naturalHeight)}
      />
    );
    if (!wide) return img;
    return (
      <div className={`poster poster--wide ${className}`} style={{ '--poster': `url("${src}")` } as CSSProperties}>
        {img}
      </div>
    );
  }

  const h = hue(title);
  return (
    <div
      className={`poster poster--placeholder ${className}`}
      style={{ background: `linear-gradient(160deg, hsl(${h} 45% 32%), hsl(${(h + 50) % 360} 50% 14%))` }}
      role="img"
      aria-label={title}
    >
      <span>{title}</span>
    </div>
  );
}
