import { useId } from 'react';
import { getTemplateSlots } from '../editor/demoData';
import { CustomTemplateDefinition, TemplateId } from '../editor/types';

/**
 * Schematic page previews used in the layout picker, guided studio and page
 * chip. The page keeps the A4 ratio (210 × 297); the drawing uses the real
 * content geometry — 16mm side margins, a 26mm top offset for the issue row,
 * and a 178 × 248mm content box — so image and copy zones line up with the
 * page the editor renders.
 *
 * The whole schematic is one SVG made of rectangles. That keeps hundreds of
 * thumbnails cheap (the previous nested-grid version slowed the picker to a
 * crawl once every layout was visible) and guarantees that a kicker, title,
 * deck, body and caption have one size and one colour in every layout.
 * Images stay paper-light; overlay copy uses a soft scrim rather than a fake
 * dark photograph.
 */

const PAGE_W = 210;
const PAGE_H = 297;
const CONTENT = { x: 16, y: 26, w: 178, h: 248 };
const CONTENT_GAP = 4;
const TEXT_GAP = 6;

type Tone = 'ink' | 'light';
type Align = 'start' | 'center';

type CopySpec = {
  kicker?: boolean;
  title?: number;
  deck?: boolean;
  body?: number;
  caption?: boolean;
  tone?: Tone;
  align?: Align;
  panel?: boolean;
  /** Cover copy runs deck → title → caption on the real page. */
  deckFirst?: boolean;
};

type Node = {
  x: number;
  y: number;
  w: number;
  h: number;
  fill: string;
  rx?: number;
  stroke?: string;
  strokeWidth?: number;
  photo?: boolean;
  scrim?: 'top' | 'bottom' | 'left';
};

const INK = {
  kicker: 'rgba(17, 17, 17, 0.3)',
  title: 'rgba(17, 17, 17, 0.44)',
  deck: 'rgba(17, 17, 17, 0.25)',
  body: 'rgba(17, 17, 17, 0.17)',
  caption: 'rgba(17, 17, 17, 0.2)',
};

const LIGHT = {
  kicker: 'rgba(255, 255, 255, 0.72)',
  title: 'rgba(255, 255, 255, 0.94)',
  deck: 'rgba(255, 255, 255, 0.82)',
  body: 'rgba(255, 255, 255, 0.7)',
  caption: 'rgba(255, 255, 255, 0.68)',
};

const KICKER_H = 1.5;
const TITLE_H = 5.8;
const DECK_H = 2.2;
const BODY_H = 1.8;
const CAPTION_H = 1.4;
const GROUP_GAP = 3;
/** One line rhythm inside every copy group, whatever its type. */
const LINE_GAP = 1.6;

function copyHeight(spec: CopySpec) {
  let height = 0;
  let first = true;
  const group = () => {
    if (!first) {
      height += GROUP_GAP;
    }
    first = false;
  };

  if (spec.kicker) {
    group();
    height += KICKER_H;
  }
  if (spec.title) {
    group();
    height += TITLE_H * spec.title + LINE_GAP * Math.max(0, spec.title - 1);
  }
  if (spec.deck) {
    group();
    height += DECK_H * 2 + LINE_GAP;
  }
  if (spec.body) {
    group();
    height += BODY_H * spec.body + LINE_GAP * Math.max(0, spec.body - 1);
  }
  if (spec.caption) {
    group();
    height += CAPTION_H;
  }

  return height;
}

function copyNodes(x: number, y: number, w: number, spec: CopySpec): Node[] {
  const nodes: Node[] = [];
  const tone = spec.tone === 'light' ? LIGHT : INK;
  const center = spec.align === 'center';
  let cursor = y;
  let first = true;

  const group = () => {
    if (!first) {
      cursor += GROUP_GAP;
    }
    first = false;
  };
  const bar = (bx: number, by: number, bw: number, bh: number, fill: string) => {
    nodes.push({ x: bx, y: by, w: bw, h: bh, fill, rx: 0.4 });
  };
  const lineX = (lineWidth: number) => (center ? x + (w - lineWidth) / 2 : x);

  if (spec.kicker) {
    group();
    bar(lineX(Math.min(22, w * 0.7)), cursor, Math.min(22, w * 0.7), KICKER_H, tone.kicker);
    cursor += KICKER_H;
  }

  const renderDeck = () => {
    group();
    [1, 0.62].forEach((width, index) => {
      bar(lineX(w * width), cursor, w * width, DECK_H, tone.deck);
      cursor += DECK_H;
      if (index === 0) {
        cursor += LINE_GAP;
      }
    });
  };

  if (spec.deck && spec.deckFirst) {
    renderDeck();
  }

  if (spec.title) {
    group();
    for (let index = 0; index < spec.title; index += 1) {
      const lineWidth = index === 0 ? w : w * (2 / 3);
      bar(lineX(lineWidth), cursor, lineWidth, TITLE_H, tone.title);
      cursor += TITLE_H;
      if (index < spec.title - 1) {
        cursor += LINE_GAP;
      }
    }
  }

  if (spec.deck && !spec.deckFirst) {
    renderDeck();
  }

  if (spec.body) {
    group();
    for (let index = 0; index < spec.body; index += 1) {
      const width = index === spec.body - 1 && spec.body > 1 ? 0.75 : 1;
      bar(lineX(w * width), cursor, w * width, BODY_H, tone.body);
      cursor += BODY_H;
      if (index < spec.body - 1) {
        cursor += LINE_GAP;
      }
    }
  }

  if (spec.caption) {
    group();
    const width = Math.min(34, w * 0.75);
    bar(lineX(width), cursor, width, CAPTION_H, tone.caption);
  }

  if (spec.panel) {
    nodes.unshift({
      x: x - 2.4,
      y: y - 2.4,
      w: w + 4.8,
      h: copyHeight(spec) + 4.8,
      fill: 'rgba(17, 17, 17, 0.045)',
      rx: 2,
    });
  }

  return nodes;
}

function photo(x: number, y: number, w: number, h: number, fill = '#e7e0d4'): Node {
  return { x, y, w, h, fill, rx: 1, photo: true };
}

function rect(x: number, y: number, w: number, h: number, fill: string, extra: Partial<Node> = {}): Node {
  return { x, y, w, h, fill, rx: 0.4, ...extra };
}

function scrim(side: 'top' | 'bottom' | 'left', x: number, y: number, w: number, h: number): Node {
  return { x, y, w, h, fill: 'transparent', scrim: side };
}

function colBoxes(x: number, y: number, w: number, h: number, count: number, gap = CONTENT_GAP) {
  const width = (w - gap * (count - 1)) / count;
  return Array.from({ length: count }, (_, index) => ({
    x: x + index * (width + gap),
    y,
    w: width,
    h,
  }));
}

/* ── one scene per template ──────────────────────────────────────────── */

function sceneFor(templateId: TemplateId, customTemplate?: CustomTemplateDefinition | null): Node[] {
  const X = CONTENT.x;
  const Y = CONTENT.y;
  const W = CONTENT.w;
  const H = CONTENT.h;
  const scene: Node[] = [];
  const addCopy = (x: number, y: number, w: number, spec: CopySpec) => {
    scene.push(...copyNodes(x, y, w, spec));
  };
  const addPhoto = (x: number, y: number, w: number, h: number) => {
    scene.push(photo(x, y, w, h));
  };

  switch (templateId) {
    case 'cover': {
      const spec: CopySpec = { title: 2, deck: true, caption: true, deckFirst: true };
      const copyH = copyHeight(spec);
      addPhoto(X, Y, W, H - copyH - TEXT_GAP);
      addCopy(X, Y + H - copyH, W, spec);
      break;
    }
    case 'essay': {
      const leftW = W * 0.512;
      const rightX = X + leftW + TEXT_GAP;
      const rightW = W - leftW - TEXT_GAP;
      const pad = 4;
      addPhoto(X, Y, leftW, H);
      // The real copy column stretches to the full content height, so the
      // tinted panel does too.
      scene.push(rect(rightX, Y, rightW, H, 'rgba(17, 17, 17, 0.045)', { rx: 2 }));
      addCopy(rightX + pad, Y + pad, rightW - pad * 2, {
        kicker: true,
        title: 2,
        deck: true,
        body: 5,
        caption: true,
      });
      break;
    }
    case 'folio': {
      addCopy(X, Y, W * 0.66, { kicker: true, title: 2 });
      addCopy(X + W * 0.7, Y, W * 0.3, { deck: true });
      addPhoto(X, Y + 24, W, H - 24 - 8);
      addCopy(X, Y + H - CAPTION_H, W, { caption: true });
      break;
    }
    case 'grid': {
      addCopy(X, Y, W, { kicker: true, title: 1 });
      const top = Y + 16;
      const footerH = copyHeight({ body: 2, caption: true });
      const framesH = H - 16 - footerH - TEXT_GAP;
      const cells = [
        ...colBoxes(X, top, W, framesH / 2 - CONTENT_GAP / 2, 2).map((box) => ({ ...box, h: framesH / 2 - CONTENT_GAP / 2 })),
        ...colBoxes(X, top + framesH / 2 + CONTENT_GAP / 2, W, framesH / 2 - CONTENT_GAP / 2, 2).map((box) => ({
          ...box,
          h: framesH / 2 - CONTENT_GAP / 2,
        })),
      ];
      cells.forEach((box) => addPhoto(box.x, box.y, box.w, box.h));
      addCopy(X, Y + H - footerH, W, { body: 2, caption: true });
      break;
    }
    case 'diptych': {
      addCopy(X, Y, W * 0.66, { kicker: true, title: 2 });
      addCopy(X + W * 0.7, Y, W * 0.3, { deck: true });
      const footerH = copyHeight({ body: 2, caption: true });
      const framesY = Y + 24;
      const framesH = H - 24 - footerH - TEXT_GAP;
      colBoxes(X, framesY, W, framesH, 2).forEach((box) => addPhoto(box.x, box.y, box.w, box.h));
      addCopy(X, Y + H - footerH, W, { body: 2, caption: true });
      break;
    }
    case 'panorama': {
      addCopy(X, Y, W * 0.66, { kicker: true, title: 1 });
      addCopy(X + W * 0.7, Y, W * 0.3, { deck: true });
      const framesY = Y + 22;
      const framesH = H - 22 - CAPTION_H - TEXT_GAP - CONTENT_GAP;
      [0, 1].forEach((index) => {
        addPhoto(X, framesY + index * (framesH / 2 + CONTENT_GAP / 2), W, framesH / 2 - CONTENT_GAP / 2);
      });
      addCopy(X, Y + H - CAPTION_H, W, { caption: true });
      break;
    }
    case 'mosaic': {
      addCopy(X, Y, W * 0.66, { kicker: true, title: 2 });
      addCopy(X + W * 0.7, Y, W * 0.3, { deck: true });
      const footerH = copyHeight({ body: 2, caption: true });
      const framesY = Y + 24;
      const framesH = H - 24 - footerH - TEXT_GAP;
      const leadW = (W - CONTENT_GAP) * 0.55;
      addPhoto(X, framesY, leadW, framesH);
      const supportX = X + leadW + CONTENT_GAP;
      const supportW = W - leadW - CONTENT_GAP;
      [0, 1].forEach((index) => {
        addPhoto(supportX, framesY + index * (framesH / 2 + CONTENT_GAP / 2), supportW, framesH / 2 - CONTENT_GAP / 2);
      });
      addCopy(X, Y + H - footerH, W, { body: 2, caption: true });
      break;
    }
    case 'triptych': {
      const footerH = 22;
      const framesH = H - footerH - TEXT_GAP;
      colBoxes(X, Y, W, framesH, 3).forEach((box) => addPhoto(box.x, box.y, box.w, box.h));
      const footerY = Y + H - footerH;
      addCopy(X, footerY, W * 0.46, { kicker: true, title: 1 });
      addCopy(X + W * 0.5, footerY, W * 0.5, { deck: true, body: 2, caption: true });
      break;
    }
    case 'plate': {
      scene.push(photo(X, Y, W, H));
      scene.push(scrim('bottom', X, Y + H * 0.52, W, H * 0.48));
      const spec: CopySpec = { kicker: true, title: 2, caption: true, tone: 'light' };
      const copyH = copyHeight(spec);
      addCopy(X + 8, Y + H - copyH - 8, W * 0.7, spec);
      break;
    }
    case 'overlay': {
      scene.push(photo(X, Y, W, H));
      scene.push(scrim('top', X, Y, W, H * 0.5));
      addCopy(X + 8, Y + 8, W * 0.7, { kicker: true, title: 2, deck: true, caption: true, tone: 'light' });
      break;
    }
    case 'poster': {
      scene.push(photo(X, Y, W, H));
      scene.push(scrim('bottom', X, Y + H * 0.42, W, H * 0.58));
      const spec: CopySpec = { kicker: true, title: 2, deck: true, caption: true, tone: 'light', align: 'center' };
      const copyH = copyHeight(spec);
      addCopy(X + 26, Y + H - copyH - 12, W - 52, spec);
      break;
    }
    case 'cameo': {
      scene.push(photo(X, Y, W, H));
      scene.push(rect(X + W - 62, Y + 14, 56, 70, '#ffffff', { rx: 2 }));
      addPhoto(X + W - 58, Y + 18, 48, 62);
      scene.push(scrim('bottom', X, Y + H * 0.4, W, H * 0.6));
      const spec: CopySpec = { kicker: true, title: 2, deck: true, caption: true, tone: 'light' };
      const copyH = copyHeight(spec);
      addCopy(X + 8, Y + H - copyH - 8, W * 0.55, spec);
      break;
    }
    case 'bleed': {
      scene.push(photo(X, Y, W, H));
      const spec: CopySpec = { kicker: true, title: 2, deck: true, caption: true };
      const copyH = copyHeight(spec);
      const cardH = copyH + 14;
      scene.push(rect(X, Y + H - cardH, W * 0.72, cardH, '#ffffff', { rx: 1, stroke: 'rgba(17,17,17,0.09)' }));
      addCopy(X + 7, Y + H - cardH + 7, W * 0.72 - 14, spec);
      break;
    }
    case 'contrast': {
      addPhoto(X, Y, W, H * 0.33);
      const lowerY = Y + H * 0.33 + CONTENT_GAP;
      const lowerH = H - (lowerY - Y);
      addPhoto(X, lowerY, W / 2 - CONTENT_GAP / 2, lowerH);
      const copyX = X + W / 2 + CONTENT_GAP / 2;
      const copyW = W / 2 - CONTENT_GAP / 2;
      const pad = 4;
      scene.push(rect(copyX, lowerY, copyW, lowerH, 'rgba(17, 17, 17, 0.045)', { rx: 2 }));
      addCopy(copyX + pad, lowerY + pad, copyW - pad * 2, {
        kicker: true,
        title: 2,
        deck: true,
        body: 4,
      });
      break;
    }
    case 'band': {
      addPhoto(X, Y, W, H * 0.44);
      const headlineY = Y + H * 0.44 + TEXT_GAP;
      addCopy(X, headlineY, W * 0.6, { kicker: true, title: 2 });
      addCopy(X + W * 0.62, headlineY, W * 0.38, { deck: true, caption: true });
      const pairH = H * 0.26;
      colBoxes(X, Y + H - pairH, W, pairH, 2).forEach((box) => addPhoto(box.x, box.y, box.w, box.h));
      break;
    }
    case 'stack': {
      addCopy(X, Y, W, { kicker: true, title: 2 });
      const heroY = Y + 24;
      const heroH = H * 0.4;
      addPhoto(X, heroY, W, heroH);
      const lowerY = heroY + heroH + TEXT_GAP;
      const lowerH = H - (lowerY - Y);
      const asideW = W * 0.42;
      const pad = 4;
      scene.push(rect(X, lowerY, asideW, lowerH, 'rgba(17, 17, 17, 0.045)', { rx: 2 }));
      addCopy(X + pad, lowerY + pad, asideW - pad * 2, { deck: true, body: 3, caption: true });
      addPhoto(X + W * 0.45, lowerY, W * 0.55, lowerH);
      break;
    }
    case 'feature': {
      addCopy(X, Y, W * 0.66, { kicker: true, title: 2 });
      addCopy(X + W * 0.7, Y, W * 0.3, { deck: true });
      const headerH = 26;
      const framesY = Y + headerH;
      const framesTotal = H - headerH - CAPTION_H - CONTENT_GAP;
      const leadH = framesTotal * 0.62;
      const pairH = framesTotal - leadH - CONTENT_GAP;
      addPhoto(X, framesY, W, leadH);
      const pairY = framesY + leadH + CONTENT_GAP;
      colBoxes(X, pairY, W, pairH, 2).forEach((box) => addPhoto(box.x, box.y, box.w, box.h));
      addCopy(X, Y + H - CAPTION_H, W, { caption: true });
      break;
    }
    case 'contact': {
      addCopy(X, Y, W * 0.66, { kicker: true, title: 1 });
      addCopy(X + W * 0.7, Y, W * 0.3, { caption: true });
      const framesY = Y + 22;
      const framesH = H - 22;
      const columnW = (W - CONTENT_GAP) / 2;
      const square = columnW;
      addPhoto(X, framesY, columnW, square);
      addPhoto(X, framesY + square + CONTENT_GAP, columnW, framesH - square - CONTENT_GAP);
      const rightX = X + columnW + CONTENT_GAP;
      addPhoto(rightX, framesY, columnW, framesH - square - CONTENT_GAP);
      addPhoto(rightX, framesY + framesH - square, columnW, square);
      break;
    }
    case 'strip': {
      addCopy(X, Y, W * 0.66, { kicker: true, title: 1 });
      addCopy(X + W * 0.7, Y, W * 0.3, { deck: true });
      const headerH = 22;
      const heroY = Y + headerH;
      const total = H - headerH - CAPTION_H - CONTENT_GAP;
      const heroH = total * 0.58;
      const rowH = total - heroH - CONTENT_GAP;
      addPhoto(X, heroY, W, heroH);
      const rowY = heroY + heroH + CONTENT_GAP;
      colBoxes(X, rowY, W, rowH, 3).forEach((box) => addPhoto(box.x, box.y, box.w, box.h));
      addCopy(X, Y + H - CAPTION_H, W, { caption: true });
      break;
    }
    case 'quintet': {
      addCopy(X, Y, W * 0.66, { kicker: true, title: 1 });
      addCopy(X + W * 0.7, Y, W * 0.3, { deck: true });
      const headerH = 22;
      const total = H - headerH - CAPTION_H - CONTENT_GAP;
      const topH = (total - CONTENT_GAP) / 2;
      const topY = Y + headerH;
      colBoxes(X, topY, W, topH, 2).forEach((box) => addPhoto(box.x, box.y, box.w, box.h));
      const bottomY = topY + topH + CONTENT_GAP;
      const bottomH = total - topH - CONTENT_GAP;
      colBoxes(X, bottomY, W, bottomH, 3).forEach((box) => addPhoto(box.x, box.y, box.w, box.h));
      addCopy(X, Y + H - CAPTION_H, W, { caption: true });
      break;
    }
    case 'hexa': {
      addCopy(X, Y, W * 0.66, { kicker: true, title: 1 });
      addCopy(X + W * 0.7, Y, W * 0.3, { deck: true });
      const gridY = Y + 22;
      const gridH = H - 22 - CAPTION_H - TEXT_GAP;
      const cellW = (W - CONTENT_GAP * 2) / 3;
      const cellH = (gridH - CONTENT_GAP) / 2;
      for (let row = 0; row < 2; row += 1) {
        for (let column = 0; column < 3; column += 1) {
          addPhoto(X + column * (cellW + CONTENT_GAP), gridY + row * (cellH + CONTENT_GAP), cellW, cellH);
        }
      }
      addCopy(X, Y + H - CAPTION_H, W, { caption: true });
      break;
    }
    case 'custom': {
      if (customTemplate) {
        customTemplate.frames.forEach((frame) => {
          addPhoto(X + (frame.x / 100) * W, Y + (frame.y / 100) * H, (frame.width / 100) * W, (frame.height / 100) * H);
        });
        const textX = X + (customTemplate.text.x / 100) * W;
        const textY = Y + (customTemplate.text.y / 100) * H;
        const textW = (customTemplate.text.width / 100) * W;
        const textH = (customTemplate.text.height / 100) * H;
        addCopy(textX, textY, textW, { title: 1, body: textH > 30 ? 2 : 0 });
      }
      break;
    }
    default:
      break;
  }

  return scene;
}

/**
 * The image boxes of one page in page millimetres, in the template's canonical
 * slot order, plus the share of the 178 × 248 mm content canvas each one takes.
 *
 * This is the same drawing the layout cards render, so the copy writer can tell
 * the model how large a photo area really is: a 178 × 210 mm hero and an
 * 87 × 110 mm grid cell are not the same writing job, and the model cannot see
 * the page otherwise.
 */
export function pageFrameBoxes(
  templateId: TemplateId,
  customTemplate?: CustomTemplateDefinition | null,
): Array<{ slot: string; w: number; h: number; share: number }> {
  const slots = getTemplateSlots(templateId, customTemplate);
  const photos = sceneFor(templateId, customTemplate).filter((node) => node.photo);
  const contentArea = CONTENT.w * CONTENT.h;

  return photos.map((node, index) => ({
    slot: slots[index] ?? `frame-${index + 1}`,
    w: Math.round(node.w),
    h: Math.round(node.h),
    share: Math.round(((node.w * node.h) / contentArea) * 100) / 100,
  }));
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
  const uid = useId().replace(/:/g, '');
  const scene = sceneFor(templateId, customTemplate);

  return (
    <div className={`layout-thumb layout-thumb--${templateId} ${className}`.trim()} aria-hidden="true">
      <div className="layout-thumb__page">
        <svg className="layout-thumb__svg" viewBox={`0 0 ${PAGE_W} ${PAGE_H}`} focusable="false" aria-hidden="true">
          <defs>
            <linearGradient id={`${uid}-bottom`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#111111" stopOpacity="0" />
              <stop offset="1" stopColor="#111111" stopOpacity="0.26" />
            </linearGradient>
            <linearGradient id={`${uid}-top`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#111111" stopOpacity="0.26" />
              <stop offset="1" stopColor="#111111" stopOpacity="0" />
            </linearGradient>
            <linearGradient id={`${uid}-left`} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stopColor="#111111" stopOpacity="0.24" />
              <stop offset="1" stopColor="#111111" stopOpacity="0" />
            </linearGradient>
          </defs>

          {/* Issue row, mirroring the real page meta line. */}
          <rect x={CONTENT.x} y={17} width={22} height={1.4} rx={0.4} fill="rgba(17,17,17,0.2)" />
          <rect x={PAGE_W - CONTENT.x - 14} y={17} width={14} height={1.4} rx={0.4} fill="rgba(17,17,17,0.16)" />

          {scene.map((node, index) => {
            if (node.scrim) {
              return (
                <rect
                  key={index}
                  x={node.x}
                  y={node.y}
                  width={node.w}
                  height={node.h}
                  fill={`url(#${uid}-${node.scrim})`}
                />
              );
            }

            if (node.photo) {
              const glyph = Math.min(node.w, node.h) * 0.32;
              const gx = node.x + node.w / 2 - glyph / 2;
              const gy = node.y + node.h / 2 - glyph / 2;
              return (
                <g key={index}>
                  <rect
                    x={node.x}
                    y={node.y}
                    width={node.w}
                    height={node.h}
                    rx={node.rx ?? 1}
                    fill={node.fill}
                    stroke={node.stroke ?? 'rgba(17,17,17,0.07)'}
                    strokeWidth={node.strokeWidth ?? 0.3}
                  />
                  <svg
                    x={gx}
                    y={gy}
                    width={glyph}
                    height={glyph}
                    viewBox="0 0 24 24"
                    preserveAspectRatio="xMidYMid meet"
                  >
                    <g fill="rgba(17,17,17,0.16)">
                      <circle cx="8" cy="8" r="2.2" />
                      <path d="M3.4 19.2 9.6 12l3.7 4.2 2.6-2.9 4.7 5.9Z" />
                    </g>
                  </svg>
                </g>
              );
            }

            return (
              <rect
                key={index}
                x={node.x}
                y={node.y}
                width={node.w}
                height={node.h}
                rx={node.rx ?? 0.4}
                fill={node.fill}
                stroke={node.stroke}
                strokeWidth={node.strokeWidth}
              />
            );
          })}
        </svg>
      </div>
    </div>
  );
}
