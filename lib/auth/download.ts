/**
 * What a download link answers when it cannot hand over its file.
 *
 * These routes are opened as links, so a refusal lands in a browser tab of its
 * own. A line of JSON there ({"error":"Not authorized"}) told a person nothing.
 * Signed out, the link goes to sign in and comes back to the file; otherwise
 * the tab says why in a sentence, with the status still set for any script.
 */

const TEXT = { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' };

/** Only a path on this site is kept, so the sign-in page sends nobody elsewhere. */
function backTo(request: Request): string {
  const url = new URL(request.url);
  return `${url.pathname}${url.search}`;
}

export function downloadRefused(request: Request, status: 401 | 403): Response {
  if (status === 401) {
    // Relative, so it holds behind Tailscale Serve, where the app's own idea
    // of its host is not the address in the person's browser.
    return new Response(null, {
      status: 303,
      headers: {
        location: `/login?next=${encodeURIComponent(backTo(request))}`,
        'cache-control': 'no-store',
      },
    });
  }
  return new Response('Your role cannot download this. Ask an administrator or the owner for it.', {
    status: 403,
    headers: TEXT,
  });
}

export function downloadNotFound(what = 'file'): Response {
  return new Response(`That ${what} was not found. Go back, reload the page and try again.`, {
    status: 404,
    headers: TEXT,
  });
}

/** A request the link itself got wrong, such as a period that ends before it starts. */
export function downloadBadRequest(sentence: string): Response {
  return new Response(sentence, { status: 400, headers: TEXT });
}
