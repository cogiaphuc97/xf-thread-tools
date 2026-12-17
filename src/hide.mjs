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
