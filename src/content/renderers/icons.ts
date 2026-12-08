/**
 * Trusted-Types-safe inline SVG icon builder for YouTube on-page content script UI.
 * Uses document.createElementNS (never innerHTML) so YouTube's strict CSP / Trusted Types never blocks it.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

export type ContentIconName =
  | 'arrow-up'
  | 'chevron-down'
  | 'chevron-up'
  | 'eye'
  | 'eye-off'
  | 'play'
  | 'x';

type SvgElementSpec = [tag: string, attrs: Record<string, string>];

const ICON_SPECS: Record<ContentIconName, ReadonlyArray<SvgElementSpec>> = {
  'arrow-up': [
    ['path', { d: 'm5 12 7-7 7 7' }],
    ['path', { d: 'M12 19V5' }],
  ],
  'chevron-down': [['path', { d: 'm6 9 6 6 6-6' }]],
  'chevron-up': [['path', { d: 'm18 15-6-6-6 6' }]],
  eye: [
    ['path', { d: 'M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z' }],
    ['circle', { cx: '12', cy: '12', r: '3' }],
  ],
  'eye-off': [
    ['path', { d: 'M9.88 9.88a3 3 0 1 0 4.24 4.24' }],
    ['path', { d: 'M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68' }],
    ['path', { d: 'M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61' }],
    ['line', { x1: '2', x2: '22', y1: '2', y2: '22' }],
  ],
  play: [['polygon', { points: '6 3 20 12 6 21 6 3' }]],
  x: [
    ['path', { d: 'M18 6 6 18' }],
    ['path', { d: 'm6 6 12 12' }],
  ],
};

export function createContentIcon(
  name: ContentIconName,
  size = 13,
  extraClass = ''
): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.1');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('data-ytai-icon', name);
  svg.setAttribute('class', extraClass ? `ytai-icon ${extraClass}` : 'ytai-icon');

  for (const [tag, attrs] of ICON_SPECS[name]) {
    const child = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      child.setAttribute(k, v);
    }
    svg.appendChild(child);
  }
  return svg;
}
