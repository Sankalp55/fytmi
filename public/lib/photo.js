// Gets a photo ready in the browser: turns it upright, shrinks it, and drops hidden data such as location.
import { h, headers, stillYours } from './ui.js';

const send = (path, body) => fetch(path, { method: 'POST', headers: headers(), body }).catch(() => { throw new Error('Fytmi isn’t running. Start it again, then reload this page.'); });

const draw = (bitmap, max) => {
  const k = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const canvas = h('canvas', { width: Math.round(bitmap.width * k), height: Math.round(bitmap.height * k) });
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((ok, no) => canvas.toBlob((b) => (b ? ok({ blob: b, w: canvas.width, h: canvas.height }) : no(new Error('That photo couldn’t be read.'))), 'image/jpeg', 0.88));
};

/** The day a JPEG was taken, from its hidden data. Null if it doesn't say. */
async function takenOn(file) {
  const text = new TextDecoder('latin1').decode(await file.slice(0, 131072).arrayBuffer());
  if (!/Exif/.test(text)) return null;
  // A photo can hold several dates. Editing one only ever makes a date later, so the earliest is the day it was taken.
  const all = [...text.matchAll(/((?:19|20)\d{2}):([01]\d):([0-3]\d) \d{2}:\d{2}:\d{2}/g)].map((m) => m.slice(1, 4).join('-')).sort();
  return all[0] ?? null;
}

/** Returns {full, small, w, h, taken, url}. Works for JPEG, PNG, WebP and iPhone HEIC. */
export async function preparePhoto(file) {
  let source = file;
  let taken = await takenOn(file);
  let bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => null);
  if (!bitmap) {
    const res = await send('/api/convert', file);
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      await stillYours(res, data);
      throw new Error(data.error || 'That file isn’t a photo this app can open.');
    }
    taken = res.headers.get('X-Taken') || taken;
    source = await res.blob();
    bitmap = await createImageBitmap(source, { imageOrientation: 'from-image' });
  }
  const [full, small] = [await draw(bitmap, 1600), await draw(bitmap, 480)];
  bitmap.close();
  return { full: full.blob, small: small.blob, w: full.w, h: full.h, taken, url: URL.createObjectURL(small.blob) };
}

/** Saves a prepared photo. info: {kind: 'progress' | 'chat', date, pose} */
export async function savePhoto(p, info) {
  const q = new URLSearchParams({ full: p.full.size, w: p.w, h: p.h });
  for (const [k, v] of Object.entries(info)) if (v) q.set(k, v);
  const res = await send(`/api/photos?${q}`, new Blob([p.full, p.small]));
  const data = await res.json();
  await stillYours(res, data);
  if (!res.ok) throw new Error(data.error);
  return data;
}
