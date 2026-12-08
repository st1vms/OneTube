/**
 * Trusted-Types-safe inline SVG icon builder for YouTube on-page content script UI.
 * Uses document.createElementNS (never innerHTML) so YouTube's strict CSP / Trusted Types never blocks it.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

export type ContentIconName =
  | 'arrow-down'
  | 'arrow-up'
  | 'captions'
  | 'check'
  | 'chevron-down'
  | 'chevron-up'
  | 'eye'
  | 'eye-off'
  | 'more-vertical'
  | 'play'
  | 'skip-back'
  | 'skip-forward'
  | 'sparkles'
  | 'volume-2'
  | 'volume-x'
  | 'x';

type SvgElementSpec = [tag: string, attrs: Record<string, string>];

const ICON_SPECS: Record<ContentIconName, ReadonlyArray<SvgElementSpec>> = {
  'arrow-down': [
    ['path', { d: 'm5 12 7 7 7-7' }],
    ['path', { d: 'M12 5v14' }],
  ],
  'arrow-up': [
    ['path', { d: 'm5 12 7-7 7 7' }],
    ['path', { d: 'M12 19V5' }],
  ],
  captions: [
    ['rect', { width: '18', height: '14', x: '3', y: '5', rx: '2', ry: '2' }],
    ['path', { d: 'M7 15h4M15 15h2M7 11h2M13 11h4' }],
  ],
  check: [['path', { d: 'M20 6 9 17l-5-5' }]],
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
  'more-vertical': [
    ['circle', { cx: '12', cy: '5', r: '1.2', fill: 'currentColor', stroke: 'none' }],
    ['circle', { cx: '12', cy: '12', r: '1.2', fill: 'currentColor', stroke: 'none' }],
    ['circle', { cx: '12', cy: '19', r: '1.2', fill: 'currentColor', stroke: 'none' }],
  ],
  play: [['polygon', { points: '6 3 20 12 6 21 6 3' }]],
  'skip-back': [
    ['polygon', { points: '19 20 9 12 19 4 19 20' }],
    ['line', { x1: '5', x2: '5', y1: '19', y2: '5' }],
  ],
  'skip-forward': [
    ['polygon', { points: '5 4 15 12 5 20 5 4' }],
    ['line', { x1: '19', x2: '19', y1: '5', y2: '19' }],
  ],
  sparkles: [
    [
      'path',
      {
        d: 'm12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z',
      },
    ],
    ['path', { d: 'M5 3v4' }],
    ['path', { d: 'M19 17v4' }],
    ['path', { d: 'M3 5h4' }],
    ['path', { d: 'M17 19h4' }],
  ],
  'volume-2': [
    ['polygon', { points: '11 5 6 9 2 9 2 15 6 15 11 19 11 5' }],
    ['path', { d: 'M15.54 8.46a5 5 0 0 1 0 7.07' }],
    ['path', { d: 'M19.07 4.93a10 10 0 0 1 0 14.14' }],
  ],
  'volume-x': [
    ['polygon', { points: '11 5 6 9 2 9 2 15 6 15 11 19 11 5' }],
    ['line', { x1: '22', x2: '16', y1: '9', y2: '15' }],
    ['line', { x1: '16', x2: '22', y1: '9', y2: '15' }],
  ],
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
