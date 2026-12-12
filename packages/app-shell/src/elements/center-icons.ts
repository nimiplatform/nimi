const paths = {
  chevron: 'M8 4l6 6-6 6',
  chevronDown: 'M5 8l5 5 5-5',
  close: 'M5 5l10 10M15 5L5 15',
  search: 'M14 8.5a5.5 5.5 0 1 1-11 0 5.5 5.5 0 1 1 11 0Zm-1.5 4 4.5 4.5',
  refresh: 'M17 3.5V8h-4.5M17 8a7.2 7.2 0 1 0 0 4',
  plus: 'M10 3.5v13M3.5 10h13',
  check: 'M3.5 10.5 8 15 16.5 5.5',
  home: 'M3.5 9.5 10 4l6.5 5.5v6.5a1 1 0 0 1-1 1h-3.8v-4.5H8.3V17H4.5a1 1 0 0 1-1-1z',
  models: 'M6 6h8v8H6zM8 2.5V6M12 2.5V6M8 14v3.5M12 14v3.5M2.5 8H6M2.5 12H6M14 8h3.5M14 12h3.5',
  shield: 'M10 2.8 16 5.2v4.6c0 3.8-2.6 6.4-6 7.4-3.4-1-6-3.6-6-7.4V5.2z',
  arrowLeft: 'M15.5 10h-11m4.5-4.5L4.5 10 9 14.5',
  alert: 'M10 3.2 17 15.8H3L10 3.2Zm0 4.6v3.6m0 2.2h.01',
  sparkles: 'M10 3l1.3 3.7L15 8l-3.7 1.3L10 13l-1.3-3.7L5 8l3.7-1.3ZM15.5 13l.6 1.6 1.6.6-1.6.6-.6 1.6-.6-1.6-1.6-.6 1.6-.6Z',
  account: 'M13 6.5a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM4 17v-1a6 4 0 0 1 12 0v1',
  partners: 'M10.5 6.5a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM2 17v-1a5.5 4 0 0 1 11 0v1M14 4a2.7 2.7 0 0 1 0 5.2M15 12.5q3 .6 3 4',
  external: 'M7 4H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-3M9 11l8-8m-6 0h6v6',
  computer: 'M3 4h14v10H3zM10 14v3M6 17h8',
  disconnect: 'M13 3l-2 2M17 7l-2 2M8 7l2-2 5 5-2 2M3 17l3-3m0-5-2 2 5 5 2-2M3 3l14 14',
  signOut: 'M9 3H4v14h5M8 10h10m-4-4 4 4-4 4',
};

export function centerIcon(doc: Document, name: keyof typeof paths): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'center-icon icon-' + name);
  const path = doc.createElementNS(ns, 'path');
  path.setAttribute('d', paths[name]);
  svg.append(path);
  return svg;
}
