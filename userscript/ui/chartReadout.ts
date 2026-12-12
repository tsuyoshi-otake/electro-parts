import { formatDateTime } from '../core/format.ts';

/**
 * The pointer or keyboard selects one instant for all visible lines on both
 * charts in a panel. Charts supply the scale and value at that instant.
 */

export interface ReadoutValue {
  text: string;
  /** Where the line is drawn at that time, in viewBox units; absent where nothing is drawn. */
  y?: number;
}

export interface ReadoutLine {
  label: string;
  /** Color slot, the line's `data-series-index`. */
  index: number;
  /** The line's group. A group hidden by the store switches is left out of the readout. */
  group?: SVGGElement;
  valueAt(t: number): ReadoutValue;
}

export interface ReadoutSpec {
  /** The viewBox size. */
  width: number;
  height: number;
  /** The plot box in viewBox units; the pointer is read only inside it. */
  left: number;
  right: number;
  top: number;
  bottom: number;
  /** The time range the readout covers; a pointer outside it reads the nearest end. */
  start: number;
  end: number;
  x(t: number): number;
  time(x: number): number;
  timeText(t: number): string;
  lines: readonly ReadoutLine[];
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const LINE_HEIGHT = 15;
const PAD_X = 6;
const PAD_Y = 4;
/** Room for the color swatch in front of a named row. */
const SWATCH = 12;
/** Space between the guide and the label. */
const GAP = 10;

// Only currently mounted siblings participate. No listener on the page, and
// replacing a chart on resize or period change drops its old readout.
const readouts = new WeakMap<SVGSVGElement, (t: number | null) => void>();

function updateBox(box: Element, t: number | null): void {
  for (const peer of box.querySelectorAll<SVGSVGElement>('svg')) {
    if (peer.closest('.chart-box') === box) readouts.get(peer)?.(t);
  }
}

/** A legend change can hide a line while a touch readout is still pinned. */
export function clearReadouts(box: Element): void {
  updateBox(box, null);
}

function plottedDots(svg: SVGSVGElement) {
  return [...svg.querySelectorAll<SVGCircleElement>('.eph-dot[data-observed-at]')].map(dot => ({
    t: Number(dot.getAttribute('data-observed-at')),
    x: Number(dot.getAttribute('cx')),
    y: Number(dot.getAttribute('cy')),
    radius: Number(dot.getAttribute('r')),
    group: dot.closest<SVGGElement>('g[data-series]'),
  })).sort((a, b) => a.t - b.t);
}

export function attachReadout(doc: Document, svg: SVGSVGElement, spec: ReadoutSpec): void {
  const layer = el(doc, 'g', { class: 'eph-readout', 'aria-hidden': 'true', 'pointer-events': 'none' });
  const hit = el(doc, 'rect', {
    class: 'eph-readout-hit', x: spec.left, y: spec.top, width: Math.max(0, spec.right - spec.left), height: Math.max(0, spec.bottom - spec.top),
    fill: 'transparent', 'pointer-events': 'all', 'aria-hidden': 'true',
  });
  svg.append(layer, hit);
  const dots = plottedDots(svg);
  const title = `${svg.getAttribute('aria-label') ?? ''} 左右の矢印キーで観測点を移動できます。`;
  svg.setAttribute('tabindex', '0');
  svg.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight Home End Escape');
  svg.setAttribute('aria-label', title);
  let current: number | null = null;
  const draw = (t: number | null) => {
    layer.replaceChildren();
    current = t;
    const description = t !== null && t >= spec.start && t <= spec.end ? render(doc, layer, spec, t) : '';
    svg.setAttribute('aria-label', description ? `${title} ${description}` : title);
  };
  readouts.set(svg, draw);
  const select = (t: number | null) => {
    const box = svg.closest('.chart-box');
    if (box) updateBox(box, t);
    else draw(t);
  };
  const show = (event: MouseEvent) => {
    const box = svg.getBoundingClientRect();
    if (!(box.width > 0)) return;
    const px = (event.clientX - box.left) * spec.width / box.width;
    const py = (event.clientY - box.top) * spec.height / box.height;
    // Pixel rounding can miss an isolated observation. Only a direct hit on
    // its marker can move the guide; never substitute nearby values per line.
    let t = Math.min(spec.end, Math.max(spec.start, spec.time(px)));
    let nearest = Infinity;
    const tolerance = spec.width / box.width;
    let lo = 0;
    let hi = dots.length;
    while (lo < hi) {
      const middle = (lo + hi) >>> 1;
      if (dots[middle]!.x < px - tolerance) lo = middle + 1;
      else hi = middle;
    }
    for (let i = lo; i < dots.length; i++) {
      const dot = dots[i]!;
      const dx = px - dot.x;
      if (dx < -tolerance) break;
      if (dot.group?.style.display === 'none') continue;
      const distance = dx * dx + (py - dot.y) ** 2;
      if (distance <= dot.radius ** 2 && distance < nearest) {
        nearest = distance;
        t = dot.t;
      }
    }
    select(t);
  };
  hit.addEventListener('pointermove', show);
  // A tap shows the readout too. Touch pointers leave on lift, so a tapped
  // readout stays until the next tap instead of vanishing at once.
  hit.addEventListener('pointerdown', show);
  hit.addEventListener('pointerleave', (event) => {
    if ((event as PointerEvent).pointerType !== 'touch') select(null);
  });
  hit.addEventListener('pointercancel', () => select(null));

  // A window can be entirely inside a single step, without a dot of its own.
  const stops = () => {
    const times = new Set<number>();
    for (const dot of dots) if (dot.group?.style.display !== 'none') times.add(dot.t);
    if (!times.size) { times.add(spec.start); times.add(spec.end); }
    return [...times];
  };
  svg.addEventListener('focus', () => select(current ?? stops()[0]!));
  svg.addEventListener('blur', () => select(null));
  svg.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const times = stops();
    const first = times[0]!;
    const last = times[times.length - 1]!;
    const at = current;
    switch (event.key) {
      case 'ArrowRight': select(at === null ? first : times.find(t => t > at) ?? last); break;
      case 'ArrowLeft': select(at === null ? last : times.reverse().find(t => t < at) ?? first); break;
      case 'Home': select(first); break;
      case 'End': select(last); break;
      case 'Escape': select(null); break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
  });
}

function render(doc: Document, layer: SVGGElement, spec: ReadoutSpec, t: number): string {
  const visible = spec.lines.filter((line) => line.group?.style.display !== 'none');
  if (visible.length === 0) return '';
  const gx = spec.x(t);
  const rows = visible.map((line) => ({ line, value: line.valueAt(t) }));
  layer.appendChild(el(doc, 'line', { class: 'eph-readout-guide', x1: gx, x2: gx, y1: spec.top, y2: spec.bottom }));
  for (const { line, value } of rows) {
    if (value.y === undefined) continue;
    const slot = el(doc, 'g', { 'data-series-index': line.index });
    slot.appendChild(el(doc, 'circle', { class: 'eph-readout-marker', cx: gx, cy: value.y, r: 4 }));
    layer.appendChild(slot);
  }

  // One store needs no name in front of its value.
  const named = spec.lines.length > 1;
  const label = el(doc, 'g', { class: 'eph-readout-label' });
  const bg = el(doc, 'rect', { class: 'eph-readout-bg', rx: 4 });
  label.appendChild(bg);
  layer.appendChild(label);
  const texts: SVGTextElement[] = [];
  const addText = (content: string, className: string, x: number) => {
    const node = el(doc, 'text', { class: className, x, y: PAD_Y + LINE_HEIGHT * (texts.length + 1) - 3 });
    node.textContent = content;
    label.appendChild(node);
    texts.push(node);
    return node;
  };
  addText(spec.timeText(t), 'eph-readout-text eph-readout-time', PAD_X);
  for (const { line, value } of rows) {
    const node = addText(named ? `${line.label} ${value.text}` : value.text, 'eph-readout-text', named ? PAD_X + SWATCH : PAD_X);
    if (!named) continue;
    const slot = el(doc, 'g', { 'data-series-index': line.index });
    slot.appendChild(el(doc, 'circle', { class: 'eph-readout-marker', cx: PAD_X + 4, cy: Number(node.getAttribute('y')) - 4, r: 3.5 }));
    label.insertBefore(slot, node);
  }
  const w = Math.max(...texts.map((node) => Number(node.getAttribute('x')) + textWidth(node))) + PAD_X;
  const h = texts.length * LINE_HEIGHT + PAD_Y * 2;
  bg.setAttribute('width', w.toFixed(1));
  bg.setAttribute('height', String(h));
  // Right of the guide, or left of it where the right side has no room.
  let lx = gx + GAP;
  if (lx + w > spec.width - 2) lx = gx - GAP - w;
  lx = Math.max(2, lx);
  const ly = Math.max(2, Math.min(spec.top, spec.height - h - 2));
  label.setAttribute('transform', `translate(${lx.toFixed(1)} ${ly.toFixed(1)})`);
  return [formatDateTime(t), ...texts.slice(1).map(node => node.textContent)].join('、');
}

/** The laid-out width, or an estimate at the 12px label font where nothing is laid out. */
function textWidth(node: SVGTextElement): number {
  try {
    const measured = node.getComputedTextLength();
    if (measured > 0) return measured;
  } catch {
    // Not laid out (no layout engine): estimate below.
  }
  let width = 0;
  for (const ch of node.textContent ?? '') width += ch.charCodeAt(0) > 0xff ? 12 : 7;
  return width;
}

function el<K extends keyof SVGElementTagNameMap>(doc: Document, name: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const node = doc.createElementNS(SVG_NS, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}
