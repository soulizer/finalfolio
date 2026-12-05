import { translate, useT } from '../i18n';
import {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  useLayoutEffect,
  PointerEvent as ReactPointerEvent,
  WheelEvent as ReactWheelEvent,
  useEffect,
  useMemo,
  useState,
  useRef,
} from 'react';
import { templateUsesBody, templateUsesDeck, templateUsesKicker } from '../editor/demoData';
import {
  calculateImageRenderGeometry,
  clamp,
  pixelOffsetToCropValue,
  resolveAssetIntrinsicSize,
  cropValueToPixelOffset,
} from '../editor/imageGeometry';
import { getAssetSource } from '../editor/assetResources';
import { thumbhashToDataUrl } from '../editor/thumbhash';
import { Asset, AssetVariantKind, CropSettings, LayoutArea, PageData } from '../editor/types';

/**
 * Blurred ThumbHash drawn under a page photo that is still loading. It renders
 * an image with no text, so the reader/export text comparison never sees
 * transient UI copy.
 */
function FramePlaceholder({ hash }: { hash: string | null | undefined }) {
  const previewUrl = thumbhashToDataUrl(hash);
  if (!previewUrl) {
    return null;
  }

  return <img className="asset-frame__preview" src={previewUrl} alt="" aria-hidden="true" draggable={false} />;
}

interface MagazinePreviewProps {
  issue: string;
  page: PageData;
  assets: Record<string, Asset>;
  assetVariant?: AssetVariantKind;
  imageDecoding?: 'sync' | 'async' | 'auto';
  imageLoading?: 'lazy' | 'eager';
  frameRadius?: number;
  pageNumber?: number;
  selectedSlot?: string | null;
  interactive?: boolean;
  onSelectSlot?: (slot: string) => void;
  onAssignDroppedAsset?: (slot: string, assetId: string) => void;
  onSwapSlots?: (sourceSlot: string, targetSlot: string) => void;
  onUpdateCrop?: (slot: string, updater: (crop: CropSettings) => CropSettings) => void;
  onCropMetricsChange?: (slot: string, metrics: { maxOffsetX: number; maxOffsetY: number } | null) => void;
  onRequestUpload?: (slot: string) => void;
  onTextEditCommit?: (field: 'kicker' | 'title' | 'deck' | 'body' | 'caption', value: string) => void;
  localizeContent?: boolean;
}

type PageTextField = 'kicker' | 'title' | 'deck' | 'body' | 'caption';

const eastAsianTextPattern = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/;

function hasEastAsianText(...values: Array<string | null | undefined>) {
  return values.some((value) => Boolean(value && eastAsianTextPattern.test(value)));
}

function fallbackFrameStyle(crop?: CropSettings): CSSProperties {
  return {
    inset: 0,
    width: '100%',
    height: '100%',
    objectFit: crop?.fit ?? 'cover',
    objectPosition: `${crop?.x ?? 50}% ${crop?.y ?? 50}%`,
    transform: `scale(${crop?.scale ?? 1})`,
  };
}

function createInteractiveFrameStyle(
  geometry: ReturnType<typeof calculateImageRenderGeometry>,
  crop: CropSettings | undefined,
): CSSProperties {
  if (!crop || !geometry) {
    return fallbackFrameStyle(crop);
  }

  return {
    left: '50%',
    top: '50%',
    width: `${geometry.baseWidth}px`,
    height: `${geometry.baseHeight}px`,
    transform: `translate(-50%, -50%) translate(${geometry.offsetX}px, ${geometry.offsetY}px) scale(${crop.scale})`,
  };
}

function getFallbackCrop(crop?: CropSettings): CropSettings {
  return {
    x: crop?.x ?? 50,
    y: crop?.y ?? 50,
    scale: crop?.scale ?? 1,
    fit: crop?.fit ?? 'cover',
  };
}

function readStableFrameSize(frame: HTMLButtonElement | HTMLDivElement) {
  const computed = window.getComputedStyle(frame);
  const computedWidth = Number.parseFloat(computed.width);
  const computedHeight = Number.parseFloat(computed.height);

  if (Number.isFinite(computedWidth) && computedWidth > 0 && Number.isFinite(computedHeight) && computedHeight > 0) {
    return {
      width: computedWidth,
      height: computedHeight,
    };
  }

  const clientWidth = frame.clientWidth;
  const clientHeight = frame.clientHeight;
  if (clientWidth > 0 && clientHeight > 0) {
    return {
      width: clientWidth,
      height: clientHeight,
    };
  }

  const rect = frame.getBoundingClientRect();
  return {
    width: rect.width,
    height: rect.height,
  };
}

const cropNudgeStep = 4;
const cropScaleStep = 0.06;

function areaStyle(area: LayoutArea): CSSProperties {
  return {
    left: `${area.x}%`,
    top: `${area.y}%`,
    width: `${area.width}%`,
    height: `${area.height}%`,
  };
}

function AssetFrame({
  slot,
  page,
  assets,
  selectedSlot,
  interactive,
  onSelectSlot,
  onAssignDroppedAsset,
  onSwapSlots,
  onUpdateCrop,
  onCropMetricsChange,
  onRequestUpload,
  assetVariant = 'original',
  imageDecoding,
  imageLoading = 'lazy',
  className,
  hintLabel,
}: {
  slot: string;
  page: PageData;
  assets: Record<string, Asset>;
  assetVariant?: AssetVariantKind;
  imageDecoding?: 'sync' | 'async' | 'auto';
  imageLoading?: 'lazy' | 'eager';
  selectedSlot?: string | null;
  interactive?: boolean;
  onSelectSlot?: (slot: string) => void;
  onAssignDroppedAsset?: (slot: string, assetId: string) => void;
  onSwapSlots?: (sourceSlot: string, targetSlot: string) => void;
  onUpdateCrop?: (slot: string, updater: (crop: CropSettings) => CropSettings) => void;
  onCropMetricsChange?: (slot: string, metrics: { maxOffsetX: number; maxOffsetY: number } | null) => void;
  onRequestUpload?: (slot: string) => void;
  className?: string;
  hintLabel?: string;
}) {
  const t = useT();
  const assetId = page.slots[slot];
  const asset = assetId ? assets[assetId] : null;
  const assetSource = getAssetSource(asset, assetVariant);
  const isSelected = selectedSlot === slot;
  const canAdjustCrop = Boolean(interactive && asset && isSelected && onUpdateCrop);
  const [isDragging, setIsDragging] = useState(false);
  const [isDropTarget, setIsDropTarget] = useState(false);
  const [imageState, setImageState] = useState<'loading' | 'ready' | 'error'>('loading');
  const frameClassName = `asset-frame ${className ?? ''} ${isSelected ? 'is-selected' : ''} ${canAdjustCrop ? 'is-draggable' : ''} ${isDragging ? 'is-dragging' : ''} ${isDropTarget ? 'is-drop-target' : ''}`.trim();
  const slotHint = hintLabel ?? slot;
  const frameRef = useRef<HTMLButtonElement | HTMLDivElement | null>(null);
  const setFrameElement = (node: HTMLButtonElement | HTMLDivElement | null) => {
    frameRef.current = node;
  };
  const imageRef = useRef<HTMLImageElement | null>(null);
  const [frameSize, setFrameSize] = useState({ width: 0, height: 0 });
  const [naturalSize, setNaturalSize] = useState({ width: 0, height: 0 });
  // getFallbackCrop allocates a fresh object. Memoising it keeps imageGeometry and
  // dragMetrics referentially stable, which the crop-metrics effect below depends on.
  const crop = useMemo(() => getFallbackCrop(page.crops[slot]), [page.crops, slot]);
  const intrinsicSize = useMemo(
    () => resolveAssetIntrinsicSize(asset, naturalSize),
    [asset, naturalSize],
  );
  const imageGeometry = useMemo(
    () => calculateImageRenderGeometry(frameSize, intrinsicSize, crop),
    [crop, frameSize, intrinsicSize],
  );
  const interactiveImageStyle = useMemo(() => createInteractiveFrameStyle(imageGeometry, crop), [crop, imageGeometry]);
  const hasAsset = Boolean(asset);
  useEffect(() => {
    setImageState('loading');
    const image = imageRef.current;
    if (!image) {
      return undefined;
    }
    const check = () => {
      if (!image.complete) {
        return;
      }
      setImageState(image.naturalWidth > 0 ? 'ready' : 'error');
    };
    check();
    const timer = window.setTimeout(check, 1200);
    return () => window.clearTimeout(timer);
  }, [assetSource, asset?.id]);
  const frameReady = frameSize.width > 0 && frameSize.height > 0;
  const geometryReady = !hasAsset || Boolean(imageGeometry);
  const dragMetrics = useMemo(() => {
    if (!imageGeometry) {
      return {
        maxOffsetX: 0,
        maxOffsetY: 0,
      };
    }

    return {
      maxOffsetX: imageGeometry.maxOffsetX,
      maxOffsetY: imageGeometry.maxOffsetY,
    };
  }, [imageGeometry]);
  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startOffsetX: number;
    startOffsetY: number;
    maxOffsetX: number;
    maxOffsetY: number;
    startCrop: CropSettings;
    target: HTMLButtonElement;
  } | null>(null);

  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame || typeof ResizeObserver === 'undefined') {
      return;
    }

    const updateFrameSize = (nextWidth: number, nextHeight: number) => {
      setFrameSize((current) =>
        Math.abs(current.width - nextWidth) < 0.1 && Math.abs(current.height - nextHeight) < 0.1
          ? current
          : { width: nextWidth, height: nextHeight },
      );
    };

    const initialSize = readStableFrameSize(frame);
    updateFrameSize(initialSize.width, initialSize.height);
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) {
        const fallbackSize = readStableFrameSize(frame);
        updateFrameSize(fallbackSize.width, fallbackSize.height);
        return;
      }

      // Prefer the content box reported by ResizeObserver so preview image geometry
      // follows the same untransformed frame dimensions across editor, homepage, and admin surfaces.
      const nextWidth = entry.contentRect.width || frame.clientWidth || frame.getBoundingClientRect().width;
      const nextHeight = entry.contentRect.height || frame.clientHeight || frame.getBoundingClientRect().height;
      updateFrameSize(nextWidth, nextHeight);
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setNaturalSize({ width: 0, height: 0 });
  }, [asset?.id, assetSource]);

  useEffect(() => {
    const image = imageRef.current;
    if (!image?.complete || !image.naturalWidth || !image.naturalHeight) {
      return;
    }

    setNaturalSize((current) =>
      current.width === image.naturalWidth && current.height === image.naturalHeight
        ? current
        : { width: image.naturalWidth, height: image.naturalHeight },
    );
  }, [asset?.id, assetSource]);

  const onCropMetricsChangeRef = useRef(onCropMetricsChange);
  onCropMetricsChangeRef.current = onCropMetricsChange;

  useEffect(() => {
    const notify = onCropMetricsChangeRef.current;
    if (!interactive || !notify) {
      return;
    }

    notify(slot, asset ? dragMetrics : null);
    return () => onCropMetricsChangeRef.current?.(slot, null);
  }, [asset, dragMetrics, interactive, slot]);

  function nudgeCropByPixels(axis: 'x' | 'y', deltaPixels: number) {
    if (!onUpdateCrop) {
      return;
    }

    const maxOffset = axis === 'x' ? dragMetrics.maxOffsetX : dragMetrics.maxOffsetY;
    if (maxOffset <= 0) {
      return;
    }

    onUpdateCrop(slot, (crop) => {
      const safeCrop = getFallbackCrop(crop);
      const currentOffset = cropValueToPixelOffset(safeCrop[axis], maxOffset);
      const nextOffset = clamp(currentOffset + deltaPixels, -maxOffset, maxOffset);
      return {
        ...safeCrop,
        [axis]: pixelOffsetToCropValue(nextOffset, maxOffset),
      };
    });
  }

  function stopCropInteraction() {
    const dragState = dragStateRef.current;
    if (dragState?.target.hasPointerCapture(dragState.pointerId)) {
      dragState.target.releasePointerCapture(dragState.pointerId);
    }
    setIsDragging(false);
    dragStateRef.current = null;
    window.removeEventListener('pointermove', handlePointerMove);
    window.removeEventListener('pointerup', stopCropInteraction);
    window.removeEventListener('pointercancel', stopCropInteraction);
  }

  function handlePointerMove(event: PointerEvent) {
    const dragState = dragStateRef.current;
    if (!dragState || !onUpdateCrop || event.pointerId !== dragState.pointerId) {
      return;
    }

    event.preventDefault();
    const nextOffsetX = clamp(dragState.startOffsetX + (event.clientX - dragState.startX), -dragState.maxOffsetX, dragState.maxOffsetX);
    const nextOffsetY = clamp(dragState.startOffsetY + (event.clientY - dragState.startY), -dragState.maxOffsetY, dragState.maxOffsetY);
    onUpdateCrop(slot, (crop) => ({
      ...getFallbackCrop(crop),
      x: pixelOffsetToCropValue(nextOffsetX, dragState.maxOffsetX),
      y: pixelOffsetToCropValue(nextOffsetY, dragState.maxOffsetY),
    }));
  }

  function startCropInteraction(event: ReactPointerEvent<HTMLButtonElement>) {
    onSelectSlot?.(slot);
    if (!canAdjustCrop || event.button !== 0) {
      return;
    }

    event.preventDefault();
    setIsDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.focus({ preventScroll: true });
    const startCrop = getFallbackCrop(page.crops[slot]);
    const startOffsetX = cropValueToPixelOffset(startCrop.x, dragMetrics.maxOffsetX);
    const startOffsetY = cropValueToPixelOffset(startCrop.y, dragMetrics.maxOffsetY);
    dragStateRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startOffsetX,
      startOffsetY,
      maxOffsetX: dragMetrics.maxOffsetX,
      maxOffsetY: dragMetrics.maxOffsetY,
      startCrop,
      target: event.currentTarget,
    };
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', stopCropInteraction);
    window.addEventListener('pointercancel', stopCropInteraction);
  }

  function handleWheel(event: ReactWheelEvent<HTMLButtonElement>) {
    if (!canAdjustCrop || !onUpdateCrop) {
      return;
    }

    event.preventDefault();
    const delta = event.deltaY < 0 ? cropScaleStep : -cropScaleStep;
    onUpdateCrop(slot, (crop) => ({
      ...crop,
      scale: clamp(crop.scale + delta, 1, 4),
    }));
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (!canAdjustCrop || !onUpdateCrop) {
      return;
    }

    switch (event.key) {
      case t('ArrowLeft'):
        event.preventDefault();
        nudgeCropByPixels('x', -cropNudgeStep);
        return;
      case t('ArrowRight'):
        event.preventDefault();
        nudgeCropByPixels('x', cropNudgeStep);
        return;
      case t('ArrowUp'):
        event.preventDefault();
        nudgeCropByPixels('y', -cropNudgeStep);
        return;
      case t('ArrowDown'):
        event.preventDefault();
        nudgeCropByPixels('y', cropNudgeStep);
        return;
      case '+':
      case '=':
        event.preventDefault();
        onUpdateCrop(slot, (crop) => ({
          ...crop,
          scale: clamp(crop.scale + cropScaleStep, 1, 4),
        }));
        return;
      case '-':
      case '_':
        event.preventDefault();
        onUpdateCrop(slot, (crop) => ({
          ...crop,
          scale: clamp(crop.scale - cropScaleStep, 1, 4),
        }));
        return;
      default:
        return;
    }
  }

  useEffect(() => () => stopCropInteraction(), []);

  const content = (
    <>
      <div className="asset-frame__media">
        {asset && imageState === 'loading' ? <FramePlaceholder hash={asset.placeholder} /> : null}
        {asset ? (
          <img
            key={`${page.id}:${slot}:${asset.id}:${
              assetSource.startsWith('data:') ? `${assetSource.length}:${assetSource.slice(-32)}` : assetSource
            }`}
            ref={imageRef}
            alt={asset.name}
            src={assetSource}
            className="asset-frame__image"
            style={interactiveImageStyle}
            draggable={false}
            loading={imageLoading}
            decoding={imageDecoding ?? (assetVariant === 'original' ? 'sync' : 'async')}
            onDragStart={(event) => event.preventDefault()}
            onLoad={(event) => {
              setImageState('ready');
              setNaturalSize({
                width: event.currentTarget.naturalWidth,
                height: event.currentTarget.naturalHeight,
              });
            }}
            onError={() => setImageState('error')}
          />
        ) : interactive ? (
          <span className="asset-frame__placeholder">{t('Drop a photo here')}</span>
        ) : null}
      </div>
      {interactive && asset && imageState !== 'ready' && (imageState === 'error' || !asset.placeholder) ? (
        // The label lives in a data attribute and is drawn through CSS content
        // so the reader/export text comparison never sees transient UI copy.
        <span
          className={`asset-frame__state ${imageState === 'error' ? 'is-error' : ''}`.trim()}
          role="status"
          aria-label={imageState === 'error' ? t('Image unavailable') : t('Loading…')}
          data-label={imageState === 'error' ? t('Image unavailable') : t('Loading…')}
        />
      ) : null}
      {interactive ? <span className="asset-frame__hint">{slotHint}</span> : null}
      {interactive && asset?.pending ? <span className="asset-frame__pending">{t('Placing…')}</span> : null}
    </>
  );

  if (!interactive) {
    return (
      <div
        ref={setFrameElement}
        className={frameClassName}
        data-has-asset={hasAsset ? 'true' : 'false'}
        data-frame-ready={frameReady ? 'true' : 'false'}
        data-geometry-ready={geometryReady ? 'true' : 'false'}
      >
        {content}
      </div>
    );
  }

  return (
    <button
      ref={setFrameElement}
      type="button"
      className={frameClassName}
      data-has-asset={hasAsset ? 'true' : 'false'}
      data-frame-ready={frameReady ? 'true' : 'false'}
      data-geometry-ready={geometryReady ? 'true' : 'false'}
      aria-label={t('Select the %s frame').replace('%s', slot)}
      title={canAdjustCrop ? t('Drag to move the photo naturally. Arrow keys nudge. Use the wheel or +/- to zoom.') : undefined}
      onClick={() => onSelectSlot?.(slot)}
      onPointerDown={startCropInteraction}
      onDragStart={(event) => event.preventDefault()}
      onWheel={handleWheel}
      onKeyDown={handleKeyDown}
      onDoubleClick={() =>
        canAdjustCrop
          ? onUpdateCrop?.(slot, (crop) => ({
              ...crop,
              x: 50,
              y: 50,
            }))
          : undefined
      }
      onDragOver={(event) => {
        event.preventDefault();
        if (event.dataTransfer.types.includes('text/finalfolio-page-slot')) {
          event.dataTransfer.dropEffect = 'move';
          setIsDropTarget(true);
        }
      }}
      onDragLeave={() => setIsDropTarget(false)}
      onDrop={(event) => {
        event.preventDefault();
        setIsDropTarget(false);
        const rawSlot = event.dataTransfer.getData('text/finalfolio-page-slot');
        if (rawSlot) {
          try {
            const source = JSON.parse(rawSlot) as { pageId?: string; slot?: string };
            if (source.pageId === page.id && source.slot && source.slot !== slot) {
              onSwapSlots?.(source.slot, slot);
            }
          } catch {
            // Ignore malformed payloads from other drag sources.
          }
          return;
        }
        const droppedAssetId = event.dataTransfer.getData(t('text/finalfolio-asset'));
        if (droppedAssetId) {
          onAssignDroppedAsset?.(slot, droppedAssetId);
        }
      }}
    >
      {interactive && asset ? (
        <span
          className="asset-frame__move-handle"
          draggable
          aria-label={t('Drag to swap this photo with another frame')}
          title={t('Drag to swap this photo with another frame')}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onDragStart={(event) => {
            event.stopPropagation();
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData(
              'text/finalfolio-page-slot',
              JSON.stringify({ pageId: page.id, slot }),
            );
          }}
        >
          <svg viewBox="0 0 12 12" aria-hidden="true" fill="currentColor">
            <circle cx="4" cy="3" r="1" />
            <circle cx="8" cy="3" r="1" />
            <circle cx="4" cy="6" r="1" />
            <circle cx="8" cy="6" r="1" />
            <circle cx="4" cy="9" r="1" />
            <circle cx="8" cy="9" r="1" />
          </svg>
        </span>
      ) : null}
      {content}
    </button>
  );
}

export function MagazinePreview({
  issue,
  page,
  assets,
  assetVariant = 'original',
  imageDecoding,
  imageLoading = 'lazy',
  frameRadius,
  pageNumber,
  selectedSlot,
  interactive,
  onSelectSlot,
  onAssignDroppedAsset,
  onSwapSlots,
  onUpdateCrop,
  onCropMetricsChange,
  onRequestUpload,
  onTextEditCommit,
  localizeContent,
}: MagazinePreviewProps) {
  const t = useT();
  const customTemplate = page.customTemplate;

  // Inline stage editing: in the editor the text itself becomes editable, so the
  // copy is typed directly on the page. Blur or Escape commits the new value.
  const renderText = (field: PageTextField) => {
    if (!onTextEditCommit) {
      return localizeContent ? t(page[field]) : page[field];
    }
    return (
      <span
        className="magazine-editable"
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        tabIndex={0}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
        onBlur={(event) => {
          const value = event.currentTarget.innerText.replace(/\u00a0/g, ' ');
          if (value !== page[field]) {
            onTextEditCommit(field, value);
          }
        }}
      >
        {page[field]}
      </span>
    );
  };
  const pageHasEastAsianCopy = hasEastAsianText(
    issue,
    page.title,
    page.kicker,
    page.deck,
    page.body,
    page.caption,
    customTemplate?.name,
  );
  const pageClassName = `magazine-page magazine-page--${page.template} magazine-page--theme-${page.theme} ${
    pageHasEastAsianCopy ? 'magazine-page--cjk' : ''
  }`.trim();
  const pageStyle = {
    '--page-frame-radius': `${frameRadius ?? 18}px`,
  } as CSSProperties;
  const hasKicker = templateUsesKicker(page.template) && Boolean(page.kicker.trim());
  const hasDeck = templateUsesDeck(page.template) && Boolean(page.deck.trim());
  const hasBody = templateUsesBody(page.template, page.customTemplate) && Boolean(page.body.trim());
  const hasCaption = Boolean(page.caption.trim());
  const hasTriptychAside = hasDeck || hasBody || hasCaption;
  const renderSlot = (slot: string, options: { className?: string; hintLabel?: string } = {}) => {
    const frame = (
      <AssetFrame
        key={`${page.id}:${slot}`}
        slot={slot}
        page={page}
        assets={assets}
        assetVariant={assetVariant}
        imageDecoding={imageDecoding}
        imageLoading={imageLoading}
        selectedSlot={selectedSlot}
        interactive={interactive}
        onSelectSlot={onSelectSlot}
        onAssignDroppedAsset={onAssignDroppedAsset}
        onSwapSlots={onSwapSlots}
        onUpdateCrop={onUpdateCrop}
        onCropMetricsChange={onCropMetricsChange}
        className={options.className}
        hintLabel={options.hintLabel}
      />
    );

    if (!interactive || page.slots[slot] || !onRequestUpload) {
      return frame;
    }

    return (
      <div key={`${page.id}:${slot}:slot`} className="asset-slot">
        {frame}
        <button
          type="button"
          className="button button--ghost button--small asset-slot__upload"
          onClick={(event) => {
            event.stopPropagation();
            onRequestUpload(slot);
          }}
        >
          {t('Upload photo')}
        </button>
      </div>
    );
  };

  return (
    <article className={pageClassName} style={pageStyle}>
      <header className="magazine-page__meta">
        <span>{issue}</span>
        {pageNumber ? <span>{t('Page %s').replace('%s', String(pageNumber).padStart(2, '0'))}</span> : null}
      </header>

      {page.template === 'cover' ? (
        <div className="magazine-cover">
          <div className="magazine-cover__image">{renderSlot('hero', { hintLabel: t('Hero') })}</div>
          <div className="magazine-cover__copy magazine-heading-block">
            {hasDeck ? <p className="magazine-cover__deck magazine-text magazine-text--deck">{renderText('deck')}</p> : null}
            <h2 className="magazine-text magazine-text--title">{renderText('title')}</h2>
            {hasCaption ? <p className="magazine-text magazine-text--caption">{renderText('caption')}</p> : null}
          </div>
        </div>
      ) : null}

      {page.template === 'essay' ? (
        <div className="magazine-essay">
          <div className="magazine-essay__visual">{renderSlot('hero', { hintLabel: t('Hero') })}</div>
          <div className="magazine-essay__copy">
            <div className="magazine-essay__headline magazine-heading-block">
              {hasKicker ? <p className="magazine-kicker">{renderText('kicker')}</p> : null}
              <h2 className="magazine-text magazine-text--title">{renderText('title')}</h2>
              {hasDeck ? <p className="magazine-essay__deck magazine-text magazine-text--deck">{renderText('deck')}</p> : null}
            </div>
            {hasBody ? <p className="magazine-essay__body magazine-text magazine-text--body">{renderText('body')}</p> : null}
            {hasCaption ? <footer className="magazine-text magazine-text--caption">{renderText('caption')}</footer> : null}
          </div>
        </div>
      ) : null}

      {page.template === 'folio' ? (
        <div className="magazine-folio">
          <div className="magazine-folio__header">
            <div className="magazine-heading-block">
              {hasKicker ? <p className="magazine-kicker">{renderText('kicker')}</p> : null}
              <h2 className="magazine-text magazine-text--title">{renderText('title')}</h2>
            </div>
            {hasDeck ? <p className="magazine-folio__deck magazine-text magazine-text--deck">{renderText('deck')}</p> : null}
          </div>
          <div className="magazine-folio__visual">{renderSlot('hero', { hintLabel: t('Hero') })}</div>
          {hasCaption ? <footer className="magazine-text magazine-text--caption">{renderText('caption')}</footer> : null}
        </div>
      ) : null}

      {page.template === 'grid' ? (
        <div className="magazine-grid">
          <div className="magazine-grid__copy magazine-heading-block">
            {hasKicker ? <p className="magazine-kicker">{renderText('kicker')}</p> : null}
            <h2 className="magazine-text magazine-text--title">{renderText('title')}</h2>
          </div>
          <div className="magazine-grid__frames">
            {renderSlot('a', { hintLabel: t('Frame A') })}
            {renderSlot('b', { hintLabel: t('Frame B') })}
            {renderSlot('c', { hintLabel: t('Frame C') })}
            {renderSlot('d', { hintLabel: t('Frame D') })}
          </div>
          {hasBody || hasCaption ? (
            <div className="magazine-grid__footer">
              {hasBody ? <p className="magazine-grid__body magazine-text magazine-text--body">{renderText('body')}</p> : null}
              {hasCaption ? <footer className="magazine-text magazine-text--caption">{renderText('caption')}</footer> : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {page.template === 'diptych' ? (
        <div className="magazine-diptych">
          <div className="magazine-diptych__header">
            <div className="magazine-heading-block">
              {hasKicker ? <p className="magazine-kicker">{renderText('kicker')}</p> : null}
              <h2 className="magazine-text magazine-text--title">{renderText('title')}</h2>
            </div>
            {hasDeck ? <p className="magazine-diptych__deck magazine-text magazine-text--deck">{renderText('deck')}</p> : null}
          </div>
          <div className="magazine-diptych__frames">
            {renderSlot('left', { hintLabel: t('Left frame') })}
            {renderSlot('right', { hintLabel: t('Right frame') })}
          </div>
          {hasBody || hasCaption ? (
            <div className="magazine-diptych__footer">
              {hasBody ? <p className="magazine-diptych__body magazine-text magazine-text--body">{renderText('body')}</p> : null}
              {hasCaption ? <footer className="magazine-text magazine-text--caption">{renderText('caption')}</footer> : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {page.template === 'panorama' ? (
        <div className="magazine-panorama">
          <div className="magazine-panorama__header">
            <div className="magazine-heading-block">
              {hasKicker ? <p className="magazine-kicker">{renderText('kicker')}</p> : null}
              <h2 className="magazine-text magazine-text--title">{renderText('title')}</h2>
            </div>
            {hasDeck ? <p className="magazine-panorama__deck magazine-text magazine-text--deck">{renderText('deck')}</p> : null}
          </div>
          <div className="magazine-panorama__frames">
            {renderSlot('top', { hintLabel: t('Top frame') })}
            {renderSlot('bottom', { hintLabel: t('Bottom frame') })}
          </div>
          {hasCaption ? <footer className="magazine-text magazine-text--caption">{renderText('caption')}</footer> : null}
        </div>
      ) : null}

      {page.template === 'mosaic' ? (
        <div className="magazine-mosaic">
          <div className="magazine-mosaic__header">
            <div className="magazine-heading-block">
              {hasKicker ? <p className="magazine-kicker">{renderText('kicker')}</p> : null}
              <h2 className="magazine-text magazine-text--title">{renderText('title')}</h2>
            </div>
            {hasDeck ? <p className="magazine-mosaic__deck magazine-text magazine-text--deck">{renderText('deck')}</p> : null}
          </div>
          <div className="magazine-mosaic__frames">
            <div className="magazine-mosaic__lead">{renderSlot('lead', { hintLabel: t('Lead frame') })}</div>
            <div className="magazine-mosaic__support">
              {renderSlot('top', { hintLabel: t('Support frame A') })}
              {renderSlot('bottom', { hintLabel: t('Support frame B') })}
            </div>
          </div>
          {hasBody || hasCaption ? (
            <div className={`magazine-mosaic__footer${hasBody ? '' : ' magazine-mosaic__footer--single'}`.trim()}>
              {hasBody ? <p className="magazine-mosaic__body magazine-text magazine-text--body">{renderText('body')}</p> : null}
              {hasCaption ? <footer className="magazine-text magazine-text--caption">{renderText('caption')}</footer> : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {page.template === 'triptych' ? (
        <div className="magazine-triptych">
          <div className="magazine-triptych__frames">
            {renderSlot('a', { hintLabel: t('Frame A') })}
            {renderSlot('b', { hintLabel: t('Frame B') })}
            {renderSlot('c', { hintLabel: t('Frame C') })}
          </div>
          <div className={`magazine-triptych__footer ${hasTriptychAside ? '' : t('magazine-triptych__footer--compact')}`.trim()}>
            <div className="magazine-triptych__copy magazine-heading-block">
              {hasKicker ? <p className="magazine-kicker">{renderText('kicker')}</p> : null}
              <h2 className="magazine-text magazine-text--title">{renderText('title')}</h2>
            </div>
            {hasTriptychAside ? (
              <div className="magazine-triptych__aside">
                {hasDeck ? <p className="magazine-triptych__deck magazine-text magazine-text--deck">{renderText('deck')}</p> : null}
                {hasBody ? <p className="magazine-triptych__body magazine-text magazine-text--body">{renderText('body')}</p> : null}
                {hasCaption ? <footer className="magazine-text magazine-text--caption">{renderText('caption')}</footer> : null}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {page.template === 'plate' ? (
        <div className="magazine-plate">
          <div className="magazine-plate__visual">{renderSlot('hero', { hintLabel: t('Hero') })}</div>
          <div className="magazine-plate__copy magazine-heading-block">
            {hasKicker ? <p className="magazine-kicker">{renderText('kicker')}</p> : null}
            <h2 className="magazine-text magazine-text--title">{renderText('title')}</h2>
            {hasCaption ? <p className="magazine-text magazine-text--caption">{renderText('caption')}</p> : null}
          </div>
        </div>
      ) : null}

      {page.template === 'overlay' ? (
        <div className="magazine-overlay">
          <div className="magazine-overlay__visual">{renderSlot('hero', { hintLabel: t('Hero') })}</div>
          <div className="magazine-overlay__copy magazine-heading-block">
            {hasKicker ? <p className="magazine-kicker">{renderText('kicker')}</p> : null}
            <h2 className="magazine-text magazine-text--title">{renderText('title')}</h2>
            {hasDeck ? <p className="magazine-text magazine-text--deck">{renderText('deck')}</p> : null}
            {hasCaption ? <p className="magazine-text magazine-text--caption">{renderText('caption')}</p> : null}
          </div>
        </div>
      ) : null}

      {page.template === 'poster' ? (
        <div className="magazine-poster">
          <div className="magazine-poster__visual">{renderSlot('hero', { hintLabel: t('Hero') })}</div>
          <div className="magazine-poster__copy magazine-heading-block">
            {hasKicker ? <p className="magazine-kicker">{renderText('kicker')}</p> : null}
            <h2 className="magazine-text magazine-text--title">{renderText('title')}</h2>
            {hasDeck ? <p className="magazine-poster__deck magazine-text magazine-text--deck">{renderText('deck')}</p> : null}
            {hasCaption ? <p className="magazine-text magazine-text--caption">{renderText('caption')}</p> : null}
          </div>
        </div>
      ) : null}

      {page.template === 'cameo' ? (
        <div className="magazine-cameo">
          <div className="magazine-cameo__visual">{renderSlot('hero', { hintLabel: t('Hero') })}</div>
          <div className="magazine-cameo__inset">{renderSlot('inset', { hintLabel: t('Inset frame') })}</div>
          <div className="magazine-cameo__scrim" />
          <div className="magazine-cameo__copy magazine-heading-block">
            {hasKicker ? <p className="magazine-kicker">{renderText('kicker')}</p> : null}
            <h2 className="magazine-text magazine-text--title">{renderText('title')}</h2>
            {hasDeck ? <p className="magazine-text magazine-text--deck">{renderText('deck')}</p> : null}
            {hasCaption ? <p className="magazine-text magazine-text--caption">{renderText('caption')}</p> : null}
          </div>
        </div>
      ) : null}

      {page.template === 'stack' ? (
        <div className="magazine-stack">
          <div className="magazine-stack__header">
            <div className="magazine-heading-block">
              {hasKicker ? <p className="magazine-kicker">{renderText('kicker')}</p> : null}
              <h2 className="magazine-text magazine-text--title">{renderText('title')}</h2>
            </div>
          </div>
          <div className="magazine-stack__hero">{renderSlot('a', { hintLabel: t('Top frame') })}</div>
          <div className="magazine-stack__lower">
            <div className="magazine-stack__aside">
              {hasDeck ? <p className="magazine-stack__deck magazine-text magazine-text--deck">{renderText('deck')}</p> : null}
              {hasBody ? <p className="magazine-stack__body magazine-text magazine-text--body">{renderText('body')}</p> : null}
              {hasCaption ? <footer className="magazine-text magazine-text--caption">{renderText('caption')}</footer> : null}
            </div>
            <div className="magazine-stack__offset">{renderSlot('b', { hintLabel: t('Bottom frame') })}</div>
          </div>
        </div>
      ) : null}

      {page.template === 'feature' ? (
        <div className="magazine-feature">
          <div className="magazine-feature__header">
            <div className="magazine-heading-block">
              {hasKicker ? <p className="magazine-kicker">{renderText('kicker')}</p> : null}
              <h2 className="magazine-text magazine-text--title">{renderText('title')}</h2>
            </div>
            {hasDeck ? <p className="magazine-feature__deck magazine-text magazine-text--deck">{renderText('deck')}</p> : null}
          </div>
          <div className="magazine-feature__frames">
            {renderSlot('lead', { hintLabel: t('Lead frame') })}
            <div className="magazine-feature__pair">
              {renderSlot('left', { hintLabel: t('Left frame') })}
              {renderSlot('right', { hintLabel: t('Right frame') })}
            </div>
          </div>
          {hasCaption ? <footer className="magazine-text magazine-text--caption">{renderText('caption')}</footer> : null}
        </div>
      ) : null}

      {page.template === 'contact' ? (
        <div className="magazine-contact">
          <div className="magazine-contact__header">
            <div className="magazine-heading-block">
              {hasKicker ? <p className="magazine-kicker">{renderText('kicker')}</p> : null}
              <h2 className="magazine-text magazine-text--title">{renderText('title')}</h2>
            </div>
            {hasCaption ? <footer className="magazine-contact__caption magazine-text magazine-text--caption">{renderText('caption')}</footer> : null}
          </div>
          <div className="magazine-contact__frames">
            <div className="magazine-contact__col magazine-contact__col--left">
              <div className="magazine-contact__cell magazine-contact__cell--a">{renderSlot('a', { hintLabel: t('Lead frame') })}</div>
              <div className="magazine-contact__cell magazine-contact__cell--c">{renderSlot('c', { hintLabel: t('Frame C') })}</div>
            </div>
            <div className="magazine-contact__col magazine-contact__col--right">
              <div className="magazine-contact__cell magazine-contact__cell--b">{renderSlot('b', { hintLabel: t('Frame B') })}</div>
              <div className="magazine-contact__cell magazine-contact__cell--d">{renderSlot('d', { hintLabel: t('Frame D') })}</div>
            </div>
          </div>
        </div>
      ) : null}

      {page.template === 'bleed' ? (
        <div className="magazine-bleed">
          <div className="magazine-bleed__visual">{renderSlot('hero', { hintLabel: t('Hero') })}</div>
          <div className="magazine-bleed__card magazine-heading-block">
            {hasKicker ? <p className="magazine-kicker">{renderText('kicker')}</p> : null}
            <h2 className="magazine-text magazine-text--title">{renderText('title')}</h2>
            {hasDeck ? <p className="magazine-bleed__deck magazine-text magazine-text--deck">{renderText('deck')}</p> : null}
            {hasCaption ? <p className="magazine-text magazine-text--caption">{renderText('caption')}</p> : null}
          </div>
        </div>
      ) : null}

      {page.template === 'contrast' ? (
        <div className="magazine-contrast">
          <div className="magazine-contrast__wide">{renderSlot('wide', { hintLabel: t('Wide frame') })}</div>
          <div className="magazine-contrast__lead">{renderSlot('lead', { hintLabel: t('Portrait frame') })}</div>
          <div className="magazine-contrast__copy magazine-heading-block">
            {hasKicker ? <p className="magazine-kicker">{renderText('kicker')}</p> : null}
            <h2 className="magazine-text magazine-text--title">{renderText('title')}</h2>
            {hasDeck ? <p className="magazine-contrast__deck magazine-text magazine-text--deck">{renderText('deck')}</p> : null}
            {hasBody ? <p className="magazine-contrast__body magazine-text magazine-text--body">{renderText('body')}</p> : null}
            {hasCaption ? <footer className="magazine-text magazine-text--caption">{renderText('caption')}</footer> : null}
          </div>
        </div>
      ) : null}

      {page.template === 'band' ? (
        <div className="magazine-band">
          <div className="magazine-band__hero">{renderSlot('hero', { hintLabel: t('Lead frame') })}</div>
          <div className="magazine-band__headline">
            <div className="magazine-heading-block">
              {hasKicker ? <p className="magazine-kicker">{renderText('kicker')}</p> : null}
              <h2 className="magazine-text magazine-text--title">{renderText('title')}</h2>
            </div>
            <div className="magazine-band__aside">
              {hasDeck ? <p className="magazine-band__deck magazine-text magazine-text--deck">{renderText('deck')}</p> : null}
              {hasCaption ? <footer className="magazine-text magazine-text--caption">{renderText('caption')}</footer> : null}
            </div>
          </div>
          <div className="magazine-band__pair">
            {renderSlot('left', { hintLabel: t('Left frame') })}
            {renderSlot('right', { hintLabel: t('Right frame') })}
          </div>
        </div>
      ) : null}

      {page.template === 'strip' ? (
        <div className="magazine-strip">
          <div className="magazine-strip__header">
            <div className="magazine-heading-block">
              {hasKicker ? <p className="magazine-kicker">{renderText('kicker')}</p> : null}
              <h2 className="magazine-text magazine-text--title">{renderText('title')}</h2>
            </div>
            {hasDeck ? <p className="magazine-strip__deck magazine-text magazine-text--deck">{renderText('deck')}</p> : null}
          </div>
          <div className="magazine-strip__hero">{renderSlot('lead', { hintLabel: t('Hero frame') })}</div>
          <div className="magazine-strip__frames">
            {renderSlot('a', { hintLabel: t('Frame A') })}
            {renderSlot('b', { hintLabel: t('Frame B') })}
            {renderSlot('c', { hintLabel: t('Frame C') })}
          </div>
          {hasCaption ? <footer className="magazine-text magazine-text--caption">{renderText('caption')}</footer> : null}
        </div>
      ) : null}

      {page.template === 'quintet' ? (
        <div className="magazine-quintet">
          <div className="magazine-quintet__header">
            <div className="magazine-heading-block">
              {hasKicker ? <p className="magazine-kicker">{renderText('kicker')}</p> : null}
              <h2 className="magazine-text magazine-text--title">{renderText('title')}</h2>
            </div>
            {hasDeck ? <p className="magazine-quintet__deck magazine-text magazine-text--deck">{renderText('deck')}</p> : null}
          </div>
          <div className="magazine-quintet__top">
            {renderSlot('a', { hintLabel: t('Frame A') })}
            {renderSlot('b', { hintLabel: t('Frame B') })}
          </div>
          <div className="magazine-quintet__bottom">
            {renderSlot('c', { hintLabel: t('Frame C') })}
            {renderSlot('d', { hintLabel: t('Frame D') })}
            {renderSlot('e', { hintLabel: t('Frame E') })}
          </div>
          {hasCaption ? <footer className="magazine-text magazine-text--caption">{renderText('caption')}</footer> : null}
        </div>
      ) : null}

      {page.template === 'hexa' ? (
        <div className="magazine-hexa">
          <div className="magazine-hexa__header">
            <div className="magazine-heading-block">
              {hasKicker ? <p className="magazine-kicker">{renderText('kicker')}</p> : null}
              <h2 className="magazine-text magazine-text--title">{renderText('title')}</h2>
            </div>
            {hasDeck ? <p className="magazine-hexa__deck magazine-text magazine-text--deck">{renderText('deck')}</p> : null}
          </div>
          <div className="magazine-hexa__frames">
            {renderSlot('a', { hintLabel: t('Frame A') })}
            {renderSlot('b', { hintLabel: t('Frame B') })}
            {renderSlot('c', { hintLabel: t('Frame C') })}
            {renderSlot('d', { hintLabel: t('Frame D') })}
            {renderSlot('e', { hintLabel: t('Frame E') })}
            {renderSlot('f', { hintLabel: t('Frame F') })}
          </div>
          {hasCaption ? <footer className="magazine-text magazine-text--caption">{renderText('caption')}</footer> : null}
        </div>
      ) : null}

      {page.template === 'custom' && customTemplate ? (
        <div className="magazine-custom">
          <div className="magazine-custom__canvas">
            {customTemplate.frames.map((frame) => (
              <div key={frame.slot} className="magazine-custom__frame" style={areaStyle(frame)}>
                {renderSlot(frame.slot, { className: t('magazine-custom__asset-frame'), hintLabel: t(frame.label) })}
              </div>
            ))}
            <section className="magazine-custom__text" style={areaStyle(customTemplate.text)}>
              {/* The layout name is library metadata, not page copy: printing it
                  would put "Editorial Split" on the finished folio. */}
              <div className="magazine-heading-block">
                {hasKicker ? <p className="magazine-kicker">{renderText('kicker')}</p> : null}
                <h2 className="magazine-text magazine-text--title">{renderText('title')}</h2>
                {hasDeck ? <p className="magazine-custom__deck magazine-text magazine-text--deck">{renderText('deck')}</p> : null}
              </div>
              {hasBody ? <p className="magazine-custom__body magazine-text magazine-text--body">{renderText('body')}</p> : null}
              {hasCaption ? <footer className="magazine-text magazine-text--caption">{renderText('caption')}</footer> : null}
            </section>
          </div>
        </div>
      ) : null}
    </article>
  );
}
