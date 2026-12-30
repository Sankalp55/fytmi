// The pink y of the logo is a person holding on to the letters beside it. Here it does pull-ups.
import { h } from './ui.js';
import { still } from './motion.js';

/** The y at `up` from 0 (hanging, as in the logo) to 1 (chin over the bar). The hands stay where they are. */
function shape(up) {
  const a = (y, far) => (y - far * up).toFixed(2);
  return `M 80 70H 120Q 144 70 157.31 89.97L 200 ${a(154, 34)}L 242.69 89.97Q 256 70 280 70H 320V 106H 308Q 290 106 280.02 120.98L 187.33 ${a(260, 34)}H 129.33L 171 ${a(197.5, 36)}L 119.98 120.98Q 110 106 92 106H 80Z`;
}
const smooth = (t) => t * t * (3 - 2 * t);
/** One pull-up over t from 0 to 1: up fast, a short stop at the top, down slowly. */
const pull = (t) => (t < 0.32 ? smooth(t / 0.32) : t < 0.44 ? 1 : t < 0.86 ? 1 - smooth((t - 0.44) / 0.42) : 0);

const running = new WeakMap();
/** Makes the y in an svg do pull-ups. `reps` can be Infinity: it stops when the svg leaves the page. */
export function pullUps(svg, reps = 1, ms = 900) {
  const [body, head] = [svg.querySelector('.logo-y path'), svg.querySelector('.logo-y circle')];
  if (!body || still() || running.get(svg)) return;
  running.set(svg, true);
  const start = performance.now();
  const set = (up) => { body.setAttribute('d', shape(up)); head.setAttribute('cy', 64 - 35 * up); };
  const step = (time) => {
    const t = Math.max(0, time - start) / ms;
    if (t >= reps || !svg.isConnected || still()) { set(0); running.delete(svg); return; }
    set(pull(t % 1));
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** The person on a bar, for when the agent is working. */
export function lifter() {
  const svg = h('svg', { class: 'lifter', viewBox: '40 -8 320 272', 'aria-hidden': 'true' },
    h('rect', { class: 'lifter-bar', x: 40, y: 78, width: 320, height: 20, rx: 10 }),
    h('g', { class: 'logo-y' }, h('path', { d: shape(0) }), h('circle', { cx: 200, cy: 64, r: 27 })));
  requestAnimationFrame(() => pullUps(svg, Infinity, 1150));
  return svg;
}
