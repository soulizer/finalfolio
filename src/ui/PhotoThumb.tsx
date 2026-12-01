import { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import { thumbhashToDataUrl } from '../editor/thumbhash';

type PhotoThumbProps = {
  src: string;
  alt: string;
  className?: string;
  /** Fill an absolutely positioned parent (AI grid tiles) instead of flowing. */
  fill?: boolean;
  loading?: 'lazy' | 'eager';
  /** ThumbHash preview of the photo, shown blurred until the real one loads. */
  placeholder?: string | null;
};

/**
 * One image tile with an explicit loading/error state. While the file is in
 * flight a decoded ThumbHash paints a blurred preview, so the tile never reads
 * as an empty grey box or a broken image.
 */
export function PhotoThumb({ src, alt, className = '', fill = false, loading = 'lazy', placeholder }: PhotoThumbProps) {
  const t = useT();
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const imageRef = useRef<HTMLImageElement | null>(null);
  const previewUrl = thumbhashToDataUrl(placeholder);

  useEffect(() => {
    setState('loading');
    const image = imageRef.current;
    if (!image) {
      return undefined;
    }
    // A cached image can finish before React attaches onLoad; check once and
    // again shortly after mount.
    const check = () => {
      if (!image.complete) {
        return;
      }
      setState(image.naturalWidth > 0 ? 'ready' : 'error');
    };
    check();
    const timer = window.setTimeout(check, 1200);
    return () => window.clearTimeout(timer);
  }, [src]);

  const showPreview = Boolean(previewUrl) && state === 'loading';

  return (
    <span className={`photo-thumb ${fill ? 'photo-thumb--fill' : ''} ${className}`.trim()}>
      {showPreview ? <img className="photo-thumb__preview" src={previewUrl ?? undefined} alt="" aria-hidden="true" /> : null}
      <img
        ref={imageRef}
        src={src}
        alt={alt}
        loading={loading}
        decoding="async"
        className={state === 'ready' ? undefined : 'is-pending'}
        onLoad={() => setState('ready')}
        onError={() => setState('error')}
      />
      {state === 'error' ? (
        <span className="photo-thumb__state is-error" role="status">
          {t('Image unavailable')}
        </span>
      ) : state === 'loading' && !showPreview ? (
        <span className="photo-thumb__state">{t('Loading…')}</span>
      ) : null}
    </span>
  );
}
