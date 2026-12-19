'use client';

import { useState } from 'react';

/**
 * The version a form sends with a change, so a change someone else made in
 * the meantime is refused rather than saved over.
 *
 * The page is drawn again after every save made on it, and each time the
 * record's latest version arrives with it. A form that simply sent the latest
 * one would pair it with values typed against the version before, so the
 * check that exists to catch someone else's change would pass, and their
 * change would be quietly undone.
 *
 * So the form keeps the version it was opened at while what it edits has
 * changed underneath what was typed. It follows a new version when nothing has
 * been typed (the fields follow the record too), or when what the form edits
 * is as it was, as when only a record's place in a list moved.
 *
 * `values` is what the form edits as the server has it now, in any form that
 * compares as a string. `edited` is whether anything has been typed since the
 * form was opened or last saved.
 */
export function useOpenedVersion(
  version: number | undefined,
  values: string,
  edited: boolean,
): number | undefined {
  const [opened, setOpened] = useState({ version, values });
  if (version !== opened.version && (!edited || values === opened.values)) {
    setOpened({ version, values });
  }
  return opened.version;
}
