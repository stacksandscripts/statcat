/**
 * What a form does when its save never hears back.
 *
 * A save is sent, the server stores it, and the answer is lost on the way
 * back: a phone dropping off the shop's wifi, a laptop lid closed mid-save.
 * The browser sees a failed request, and React passes the failure to the
 * page's error boundary, which replaces the whole page with "Something went
 * wrong". Everything typed went with it, and so did the form's submission
 * key, so typing the entry again saved it a second time.
 *
 * Caught here instead, the form stays as it was, key and all, and says what
 * happened. Only a failed request is caught: an error the server raised still
 * reaches the error boundary, as it should.
 */

/** Said by an entry form, whose submission key makes saving again safe. */
export const CONNECTION_LOST_ENTRY =
  'The connection dropped before the answer came back, so this may or may not have been saved. Save again: if it was saved, it will not be recorded twice.';

/** Said by any other form, where saving again may not be safe. */
export const CONNECTION_LOST =
  'The connection dropped before the answer came back, so this may or may not have been saved. Reload the page to check before trying again.';

/**
 * Whether an error is a request that never got an answer, rather than one the
 * server raised. fetch() rejects with a TypeError, whatever the browser's own
 * wording ("Failed to fetch", "Load failed", "NetworkError…").
 */
export function isConnectionLost(error: unknown): boolean {
  return error instanceof TypeError;
}

/** A save that answers `message` in place of a lost connection. */
export function keepOnLostConnection<State extends { readonly error?: string }>(
  save: (state: Awaited<State>, formData: FormData) => State | Promise<State>,
  message: string,
): (state: Awaited<State>, formData: FormData) => Promise<State> {
  return async (state, formData) => {
    try {
      return await save(state, formData);
    } catch (error) {
      if (isConnectionLost(error)) return { error: message } as State;
      throw error;
    }
  };
}
