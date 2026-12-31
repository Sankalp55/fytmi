// Photos, online: two pictures each (large and small) in a private Vercel Blob store. Nobody can open them by their address;
// they only leave through server.mjs, after it has checked who is asking.
import { del, get, list, put } from '@vercel/blob';
import { InputError } from '../store.mjs';

const folder = (account) => `people/${account}/`;
const name = (account, id, small) => `${folder(account)}${id}${small ? '-small' : ''}.jpg`;
/** The SDK tries again for many minutes by itself, and a function has to answer long before that. */
const within = (ms) => ({ abortSignal: AbortSignal.timeout(ms) });
// The SDK reads from the real store whatever VERCEL_BLOB_API_URL says, unless it gets a full address. Only the tests set it.
const readable = (path) => (process.env.VERCEL_BLOB_API_URL ? `${new URL(process.env.VERCEL_BLOB_API_URL).origin}/${path}` : path);
/** The storage being away or full is not the same as a photo being gone, and must not look like it. */
const away = (what) => (e) => { console.error('Photo storage:', e?.message); throw Object.assign(new InputError(what), { status: 503 }); };

/** Leaves clearing up to whoever asked: the same photo may be arriving twice, and the other one may have made it. */
export async function savePhoto(account, id, full, small) {
  const how = { access: 'private', contentType: 'image/jpeg', allowOverwrite: true };
  const done = await Promise.allSettled([put(name(account, id), full, { ...how, ...within(25000) }), put(name(account, id, true), small, { ...how, ...within(25000) })]);
  const failed = done.find((d) => d.status === 'rejected');
  if (failed) away('The photo couldn’t be saved, because the photo storage isn’t answering. Try again later.')(failed.reason);
}
/** The picture as bytes, or null when it isn't there. */
export async function readPhoto(account, id, small = false) {
  const sorry = away('Photos can’t be opened right now. Try again later.');
  const found = await get(readable(name(account, id, small)), { access: 'private', ...within(20000) }).catch(sorry);
  return found && Buffer.from(await new Response(found.stream).arrayBuffer().catch(sorry));
}
export async function removePhotos(account, ids) {
  const all = ids.flatMap((id) => [name(account, id), name(account, id, true)]);
  for (let i = 0; i < all.length; i += 500) await del(all.slice(i, i + 500), within(25000)).catch(away('The photo couldn’t be deleted, because the photo storage isn’t answering. Try again later.'));
}
/** Everything somebody ever put here, also what a broken upload may have left behind. */
export async function removeAllPhotos(account) {
  const sorry = away('Your photos couldn’t be deleted right now, so your account is still there. Try again later.');
  for (let round = 0; round < 50; round += 1) {
    const { blobs, hasMore } = await list({ prefix: folder(account), limit: 500, ...within(25000) }).catch(sorry);
    if (blobs.length) await del(blobs.map((b) => b.pathname), within(25000)).catch(sorry);
    if (!hasMore) return;
  }
  sorry(new Error('More photos than expected'));
}
