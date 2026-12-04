import { CustomTemplateDefinition, TemplateId } from '../editor/types';

/**
 * Schematic page previews used in the layout picker. The outer box keeps the A4
 * ratio (210 × 297) and the inner box reproduces the real page padding
 * (16mm sides, 16mm top, 18mm bottom), so the proportions of the image and text
 * areas match what the editor actually renders.
 */
function TextLines({
  count = 2,
  short,
  className = '',
}: {
  count?: number;
  short?: boolean;
  className?: string;
}) {
  return (
    <span className={`layout-thumb__text ${short ? 'is-short' : ''} ${className}`.trim()} aria-hidden="true">
      {Array.from({ length: count }).map((_, index) => (
        <span key={index} className="layout-thumb__line" />
      ))}
    </span>
  );
}

function ImageBlock({ className = '' }: { className?: string }) {
  return (
    <span className={`layout-thumb__image ${className}`} aria-hidden="true">
      <svg viewBox="0 0 24 24" focusable="false" aria-hidden="true">
        <circle cx="8" cy="8" r="2.2" />
        <path d="M3.4 19.2 9.6 12l3.7 4.2 2.6-2.9 4.7 5.9Z" />
      </svg>
    </span>
  );
}

export function LayoutThumbnail({
  templateId,
  customTemplate,
  className = '',
}: {
  templateId: TemplateId;
  customTemplate?: CustomTemplateDefinition | null;
  className?: string;
}) {
  return (
    <div className={`layout-thumb layout-thumb--${templateId} ${className}`.trim()} aria-hidden="true">
      <div className="layout-thumb__page">
        <div className="layout-thumb__inner">
          {templateId === 'cover' ? (
            <>
              <ImageBlock />
              <div className="layout-thumb__stack layout-thumb__stack--tight">
                <TextLines count={1} short />
                <span className="layout-thumb__line layout-thumb__line--title" />
                <TextLines count={1} short />
              </div>
            </>
          ) : null}

          {templateId === 'essay' ? (
            <>
              <ImageBlock />
              <div className="layout-thumb__stack layout-thumb__stack--panel">
                <TextLines count={1} short />
                <span className="layout-thumb__line layout-thumb__line--title" />
                <span className="layout-thumb__line layout-thumb__line--title is-short" />
                <TextLines count={2} />
                <TextLines count={4} />
                <TextLines count={4} />
                <TextLines count={2} short />
              </div>
            </>
          ) : null}

          {templateId === 'folio' ? (
            <>
              <div className="layout-thumb__row">
                <div className="layout-thumb__stack layout-thumb__stack--tight">
                  <TextLines count={1} short />
                  <span className="layout-thumb__line layout-thumb__line--title" />
                </div>
                <TextLines count={1} short />
              </div>
              <ImageBlock />
              <TextLines count={1} short />
            </>
          ) : null}

          {templateId === 'grid' ? (
            <>
              <div className="layout-thumb__stack layout-thumb__stack--tight">
                <TextLines count={1} short />
                <span className="layout-thumb__line layout-thumb__line--title" />
              </div>
              <div className="layout-thumb__frames layout-thumb__frames--2x2">
                <ImageBlock />
                <ImageBlock />
                <ImageBlock />
                <ImageBlock />
              </div>
              <div className="layout-thumb__stack layout-thumb__stack--tight">
                <TextLines count={2} />
                <TextLines count={1} short />
              </div>
            </>
          ) : null}

          {templateId === 'diptych' ? (
            <>
              <div className="layout-thumb__row">
                <div className="layout-thumb__stack layout-thumb__stack--tight">
                  <TextLines count={1} short />
                  <span className="layout-thumb__line layout-thumb__line--title" />
                </div>
                <TextLines count={1} short />
              </div>
              <div className="layout-thumb__frames layout-thumb__frames--2">
                <ImageBlock />
                <ImageBlock />
              </div>
              <div className="layout-thumb__row">
                <TextLines count={2} />
                <TextLines count={1} short />
              </div>
            </>
          ) : null}

          {templateId === 'panorama' ? (
            <>
              <div className="layout-thumb__row">
                <div className="layout-thumb__stack layout-thumb__stack--tight">
                  <TextLines count={1} short />
                  <span className="layout-thumb__line layout-thumb__line--title" />
                </div>
                <TextLines count={1} short />
              </div>
              <div className="layout-thumb__frames layout-thumb__frames--rows">
                <ImageBlock />
                <ImageBlock />
              </div>
              <TextLines count={1} short />
            </>
          ) : null}

          {templateId === 'mosaic' ? (
            <>
              <div className="layout-thumb__row layout-thumb__row--aside-wide">
                <div className="layout-thumb__stack layout-thumb__stack--tight">
                  <TextLines count={1} short />
                  <span className="layout-thumb__line layout-thumb__line--title" />
                </div>
                <TextLines count={1} short />
              </div>
              <div className="layout-thumb__frames layout-thumb__frames--mosaic">
                <ImageBlock />
                <div className="layout-thumb__frames layout-thumb__frames--rows">
                  <ImageBlock />
                  <ImageBlock />
                </div>
              </div>
              <div className="layout-thumb__row layout-thumb__row--aside-wide">
                <TextLines count={2} />
                <TextLines count={1} short />
              </div>
            </>
          ) : null}

          {templateId === 'triptych' ? (
            <>
              <div className="layout-thumb__frames layout-thumb__frames--3">
                <ImageBlock />
                <ImageBlock />
                <ImageBlock />
              </div>
              <div className="layout-thumb__row">
                <div className="layout-thumb__stack layout-thumb__stack--tight">
                  <TextLines count={1} short />
                  <span className="layout-thumb__line layout-thumb__line--title" />
                </div>
                <TextLines count={2} />
                <TextLines count={1} short />
              </div>
            </>
          ) : null}

          {templateId === 'plate' ? (
            <>
              <ImageBlock />
              <span className="layout-thumb__plate-copy">
                <TextLines count={1} short className="layout-thumb__text--on-image" />
                <span className="layout-thumb__line layout-thumb__line--title layout-thumb__line--on-image" />
                <TextLines count={1} short className="layout-thumb__text--on-image" />
              </span>
            </>
          ) : null}

          {templateId === 'stack' ? (
            <>
              <div className="layout-thumb__stack layout-thumb__stack--tight">
                <TextLines count={1} short />
                <span className="layout-thumb__line layout-thumb__line--title" />
              </div>
              <ImageBlock />
              <div className="layout-thumb__row layout-thumb__row--stack">
                <div className="layout-thumb__stack layout-thumb__stack--tight layout-thumb__stack--panel">
                  <TextLines count={2} />
                  <TextLines count={1} short />
                </div>
                <ImageBlock />
              </div>
            </>
          ) : null}

          {templateId === 'feature' ? (
            <>
              <div className="layout-thumb__row">
                <div className="layout-thumb__stack layout-thumb__stack--tight">
                  <TextLines count={1} short />
                  <span className="layout-thumb__line layout-thumb__line--title" />
                </div>
                <TextLines count={2} />
              </div>
              <div className="layout-thumb__frames layout-thumb__frames--mosaic">
                <ImageBlock />
                <div className="layout-thumb__frames layout-thumb__frames--rows">
                  <ImageBlock />
                  <ImageBlock />
                </div>
              </div>
              <TextLines count={1} short />
            </>
          ) : null}

          {templateId === 'contact' ? (
            <>
              <div className="layout-thumb__row">
                <div className="layout-thumb__stack layout-thumb__stack--tight">
                  <TextLines count={1} short />
                  <span className="layout-thumb__line layout-thumb__line--title" />
                </div>
                <TextLines count={2} short />
              </div>
              <div className="layout-thumb__step">
                <div className="layout-thumb__step__col">
                  <ImageBlock className="layout-thumb__image--square" />
                  <ImageBlock />
                </div>
                <div className="layout-thumb__step__col layout-thumb__step__col--flip">
                  <ImageBlock />
                  <ImageBlock className="layout-thumb__image--square" />
                </div>
              </div>
            </>
          ) : null}

          {templateId === 'bleed' ? (
            <>
              <ImageBlock />
              <span className="layout-thumb__card">
                <TextLines count={1} short />
                <span className="layout-thumb__line layout-thumb__line--title" />
                <TextLines count={1} short />
              </span>
            </>
          ) : null}

          {templateId === 'contrast' ? (
            <>
              <ImageBlock />
              <div className="layout-thumb__row layout-thumb__row--split">
                <ImageBlock />
                <div className="layout-thumb__stack layout-thumb__stack--panel">
                  <span className="layout-thumb__line layout-thumb__line--title" />
                  <TextLines count={2} />
                  <TextLines count={3} />
                </div>
              </div>
            </>
          ) : null}

          {templateId === 'band' ? (
            <>
              <ImageBlock />
              <div className="layout-thumb__row layout-thumb__row--aside-mid">
                <div className="layout-thumb__stack layout-thumb__stack--tight">
                  <TextLines count={1} short />
                  <span className="layout-thumb__line layout-thumb__line--title" />
                </div>
                <div className="layout-thumb__stack layout-thumb__stack--tight">
                  <TextLines count={1} short />
                  <TextLines count={1} short />
                </div>
              </div>
              <div className="layout-thumb__frames layout-thumb__frames--2">
                <ImageBlock />
                <ImageBlock />
              </div>
            </>
          ) : null}

          {templateId === 'strip' ? (
            <>
              <div className="layout-thumb__row">
                <div className="layout-thumb__stack layout-thumb__stack--tight">
                  <TextLines count={1} short />
                  <span className="layout-thumb__line layout-thumb__line--title" />
                </div>
                <TextLines count={2} short />
              </div>
              <ImageBlock />
              <div className="layout-thumb__frames layout-thumb__frames--3">
                <ImageBlock />
                <ImageBlock />
                <ImageBlock />
              </div>
              <TextLines count={1} short />
            </>
          ) : null}

          {templateId === 'quintet' ? (
            <>
              <div className="layout-thumb__row">
                <div className="layout-thumb__stack layout-thumb__stack--tight">
                  <TextLines count={1} short />
                  <span className="layout-thumb__line layout-thumb__line--title" />
                </div>
                <TextLines count={2} />
              </div>
              <div className="layout-thumb__frames layout-thumb__frames--2">
                <ImageBlock />
                <ImageBlock />
              </div>
              <div className="layout-thumb__frames layout-thumb__frames--3">
                <ImageBlock />
                <ImageBlock />
                <ImageBlock />
              </div>
              <TextLines count={1} short />
            </>
          ) : null}

          {templateId === 'hexa' ? (
            <>
              <div className="layout-thumb__row">
                <div className="layout-thumb__stack layout-thumb__stack--tight">
                  <TextLines count={1} short />
                  <span className="layout-thumb__line layout-thumb__line--title" />
                </div>
                <TextLines count={2} />
              </div>
              <div className="layout-thumb__frames layout-thumb__frames--6">
                <ImageBlock />
                <ImageBlock />
                <ImageBlock />
                <ImageBlock />
                <ImageBlock />
                <ImageBlock />
              </div>
              <TextLines count={1} short />
            </>
          ) : null}

          {templateId === 'custom' ? (
            <div className="layout-thumb__custom">
              {customTemplate
                ? customTemplate.frames.map((frame) => (
                    <span
                      key={frame.slot}
                      className="layout-thumb__image layout-thumb__custom-frame"
                      style={{
                        left: `${frame.x}%`,
                        top: `${frame.y}%`,
                        width: `${frame.width}%`,
                        height: `${frame.height}%`,
                      }}
                    >
                      <svg viewBox="0 0 24 24" focusable="false" aria-hidden="true">
                        <circle cx="8" cy="8" r="2.2" />
                        <path d="M3.4 19.2 9.6 12l3.7 4.2 2.6-2.9 4.7 5.9Z" />
                      </svg>
                    </span>
                  ))
                : null}
              {customTemplate ? (
                <span
                  className="layout-thumb__custom-text"
                  style={{
                    left: `${customTemplate.text.x}%`,
                    top: `${customTemplate.text.y}%`,
                    width: `${customTemplate.text.width}%`,
                    height: `${customTemplate.text.height}%`,
                  }}
                >
                  <span className="layout-thumb__line layout-thumb__line--title" />
                  <span className="layout-thumb__line" />
                  <span className="layout-thumb__line" />
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
