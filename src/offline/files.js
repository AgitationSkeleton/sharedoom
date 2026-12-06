// Addresses of the site's own files. In the published site (tools/build_site.py)
// index.html lists each fetched file's content hash in window.__files, and a
// file's address carries it as ?v=, so a browser never mixes two versions and
// the service worker (sw.js) keeps each file once. In the repository there is
// no list and addresses stay plain.

const ROOT = new URL('../../', import.meta.url);

/** The address of a site file (a path from the site root, or a URL inside it). */
export function fileUrl(path) {
  const u = new URL(path, ROOT);
  if (u.href.startsWith(ROOT.href)) {
    const v = window.__files?.[u.pathname.slice(ROOT.pathname.length)];
    if (v) u.search = '?v=' + v;
  }
  return u;
}

/** True in the published (stamped) site. */
export const stamped = () => !!window.__files;
