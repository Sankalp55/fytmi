// The bent edge of the glass. Real glass is thick, so what lies behind its rim is seen from further in. A blur alone looks like frosted plastic.
// Only browsers built on Chromium can bend what is behind an element. Everywhere else the glass is blurred and has its bright rim, and nothing is missing.
const NS = 'http://www.w3.org/2000/svg';
const bends = Boolean(navigator.userAgentData) && CSS.supports('backdrop-filter', 'url(#a) blur(1px)') && !matchMedia('(prefers-reduced-transparency: reduce)').matches;
const maps = new Map(); // by size, because most pieces of glass come back in the size they had
let defs = null;
let count = 0;

/** A picture that says for every point where to look instead: red is sideways, green is up and down, and the middle of both is "right here". */
function map(w, h, r, band) {
  const key = [w, h, r, band].join();
  if (maps.has(key)) return maps.get(key);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const pen = canvas.getContext('2d');
  const image = pen.createImageData(w, h);
  const px = image.data;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    // How far it is to the edge of a rounded box, and which way that is.
    const [cx, cy] = [x + 0.5 - w / 2, y + 0.5 - h / 2];
    const [qx, qy] = [Math.abs(cx) - (w / 2 - r), Math.abs(cy) - (h / 2 - r)];
    const corner = qx > 0 && qy > 0;
    const deep = corner ? r - Math.hypot(qx, qy) : -Math.max(qx, qy) + r;
    const i = (y * w + x) * 4;
    let [dx, dy] = [0, 0];
    if (deep < band) {
      const t = Math.max(0, deep) / band;
      const bend = 1 - Math.sqrt(1 - (1 - t) ** 2); // the side of a drop: steep at the rim, flat further in
      const far = Math.hypot(qx, qy) || 1;
      const [nx, ny] = corner ? [qx / far, qy / far] : qx > qy ? [1, 0] : [0, 1];
      dx = -Math.sign(cx) * nx * bend;
      dy = -Math.sign(cy) * ny * bend;
    }
    px[i] = 127.5 + dx * 127.5;
    px[i + 1] = 127.5 + dy * 127.5;
    px[i + 2] = 127;
    px[i + 3] = 255;
  }
  pen.putImageData(image, 0, 0);
  const url = canvas.toDataURL();
  if (maps.size > 60) maps.clear();
  maps.set(key, url);
  return url;
}

const make = (tag, attrs, ...kids) => { const el = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); el.append(...kids); return el; };

/** Gives an element a bent rim: `band` pixels wide, looking `bend` pixels further in at the very edge. The styles use it as --lens. */
export function lens(el, { band = 16, bend = 34 } = {}) {
  if (!bends) return el;
  const id = `lens-${++count}`;
  let filter = null;
  let was = '';
  let wait = null;
  const fit = () => {
    const [w, h] = [Math.round(el.offsetWidth), Math.round(el.offsetHeight)];
    if (!w || !h) { // hidden: a chart's label may never come back, and what it leaves here would stay
      filter?.remove();
      filter = null;
      was = '';
      el.style.removeProperty('--lens');
      return;
    }
    if (w * h > 100000) return; // the menu on a computer: its edge is the edge of the window
    const r = Math.min(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0, w / 2, h / 2);
    if (was === `${w},${h},${r}`) return;
    was = `${w},${h},${r}`;
    if (!defs) { defs = make('svg', { width: 0, height: 0, 'aria-hidden': 'true', style: 'position:absolute' }); document.body.append(defs); }
    const box = { x: 0, y: 0, width: w, height: h };
    const next = make('filter', { id, ...box, filterUnits: 'userSpaceOnUse', primitiveUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB' },
      make('feImage', { ...box, href: map(w, h, r, Math.min(band, w / 2, h / 2)), preserveAspectRatio: 'none', result: 'map' }),
      make('feDisplacementMap', { in: 'SourceGraphic', in2: 'map', scale: bend * 2, xChannelSelector: 'R', yChannelSelector: 'G' }));
    if (filter) filter.replaceWith(next); else defs.append(next);
    filter = next;
    el.style.setProperty('--lens', `url(#${id})`);
  };
  // While something grows or slides its size changes on every frame. The rim is fitted once it has come to rest.
  const watch = new ResizeObserver(() => {
    if (filter && !el.isConnected) { watch.disconnect(); filter.remove(); return; }
    clearTimeout(wait);
    wait = setTimeout(fit, filter ? 90 : 0);
  });
  watch.observe(el);
  return el;
}
