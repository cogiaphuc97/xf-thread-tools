// hide: Pure helpers for reaction-gated hidden sections (hide-bbcode add-on): merge media collected across successive reaction states + pick the next required reaction id. No DOM, no fetch.

// One reaction can be active per post at a time. A locked block lists the
// reaction id(s) that reveal it; the runtime switches through the listed ids
// and merges what each state exposes. Picks the first listed id that is not
// the post's original reaction and was not tried yet.
export function hiddenReactionPick(ids, original, tried) {
  const orig = original == null ? null : String(original);
  const used = tried || [];
  for (const raw of ids || []) {
    const id = raw == null ? '' : String(raw);
    if (!id || id === '0' || id === orig) continue;
    if (used.indexOf(id) >= 0) continue;
    return id;
  }
  return null;
}

function unionList(a, b) {
  const out = [];
  const seen = new Set();
  for (const x of (a || []).concat(b || [])) {
    if (x == null || seen.has(x)) continue;
    seen.add(x);
    out.push(x);
  }
  return out;
}

function unionMap(a, b) {
  if (!a && !b) return undefined;
  return Object.assign({}, a || {}, b || {});
}

// Merge the media/links found in a later (unlocked) state of a post into the
// record already extracted from the original state. Scalar fields stay those
// of the original state (reactionCount, author, date, bodyHtml); only the
// content lists/maps grow. Returns a new object; inputs are untouched.
export function mergePostRecord(base, extra) {
  if (!extra) return base;
  const out = Object.assign({}, base, {
    links: unionList(base.links, extra.links),
    images: unionList(base.images, extra.images),
    videos: unionList(base.videos, extra.videos),
    embeds: unionList(base.embeds, extra.embeds)
  });
  const albums = unionList(base.albums, extra.albums);
  if (albums.length) out.albums = albums;
  const imgPages = unionMap(base.imgPages, extra.imgPages);
  if (imgPages && Object.keys(imgPages).length) out.imgPages = imgPages;
  const posters = unionMap(base.posters, extra.posters);
  if (posters && Object.keys(posters).length) out.posters = posters;
  return out;
}


// TTL for a post's cached unlock coverage: past this a revisit re-runs the
// reaction cycle (the site may have changed hidden blocks under the same ids).
export const HIDE_UNLOCK_TTL_MS = 6 * 3600 * 1000;

// True when every locked block's required-id list contains at least one id in
// unlockedIds. An empty block list is NOT covered (caller must have real
// blocks). Malformed/zero ids never count as coverage.
export function hiddenBlocksCovered(reqLists, unlockedIds) {
  const lists = Array.isArray(reqLists) ? reqLists : [];
  if (!lists.length) return false;
  const have = new Set((Array.isArray(unlockedIds) ? unlockedIds : []).map((x) => String(x == null ? '' : x)));
  for (const raw of lists) {
    const ids = Array.isArray(raw) ? raw : [raw];
    let ok = false;
    for (const rid of ids) {
      const s = rid == null ? '' : String(rid);
      if (s && s !== '0' && have.has(s)) { ok = true; break; }
    }
    if (!ok) return false;
  }
  return true;
}

// Unlock metadata freshness: {rids:[...], at:ms}. Invalid/inverted times are stale.
export function hideUnlockedFresh(unlocked, now, ttlMs) {
  if (!unlocked || typeof unlocked !== 'object' || !Array.isArray(unlocked.rids) || !unlocked.rids.length) return false;
  const at = Number(unlocked.at) || 0;
  const t = Number(now) || 0;
  const ttl = ttlMs == null ? HIDE_UNLOCK_TTL_MS : ttlMs;
  return at > 0 && t >= at && (t - at) < ttl;
}

// True when an unlock cycle switched away from "no reaction" (or otherwise
// left a required reaction active because the site forbids removal). Shared by
// the live and fetched paths so both surface the same user-visible note.
export function hideUnlockLeavesReaction(res) {
  return !!(res && res.changed && res.original == null);
}
