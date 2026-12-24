import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { openingTag } from './jsx-scan';

/**
 * A form with something typed in it keeps what was typed when its save is
 * refused.
 *
 * Given `action={...}` alone, React clears a form whenever its action
 * finishes, refused or not. A draft invoice's date, chosen and then refused
 * for a line short of stock, went back to today, and the next press issued
 * the invoice under today's date, for good. Forms save through `useKeptForm`
 * or `useEntryForm` (spread onto the form as `{...form}`), which clear a form
 * only once it is saved, and which keep it through a dropped connection.
 *
 * A form with nothing typed (hidden fields and a button), one whose fields
 * are controlled (`value={...}`), and one that submits from its own
 * `onSubmit` lose nothing, and pass.
 */
const files = execFileSync('git', ['ls-files', 'app', 'components'], {
  encoding: 'utf8',
})
  .split('\n')
  .filter((file) => file.endsWith('.tsx'));

/** Forms where clearing what was typed is right. Each says why. */
const CLEARED_ON_PURPOSE: Record<string, string> = {
  // A one-time code is spent or wrong once sent: the next try types a new one.
  'app/account/security/security-forms.tsx': 'one-time codes',
  'app/login/two-step/two-step-form.tsx': 'one-time code',
};

/**
 * Whether a form's own `onSubmit` sends it, in place of React's action. One
 * that only stops the event on its way (the add-product dialog's did) leaves
 * the form to React, which clears it.
 */
function submitsItself(source: string, tag: string): boolean {
  if (!/\bonSubmit=/.test(tag)) return false;
  const named = /\bonSubmit=\{(\w+)\}/.exec(tag)?.[1];
  if (!named) return tag.includes('preventDefault');
  const at = source.indexOf(`function ${named}(`);
  return at === -1 || source.slice(at, at + 1500).includes('preventDefault');
}

/** Forms in a file that pass `action` alone and hold a field that is typed into. */
function forgetfulForms(source: string): number[] {
  const lines = [];
  for (const match of source.matchAll(/<form\b/g)) {
    const tag = openingTag(source, match.index);
    // A search or filter form goes to an address; nothing is saved or refused.
    if (/\bmethod="get"/.test(tag)) continue;
    if (!/\baction=\{/.test(tag) || /\{\.\.\./.test(tag) || submitsItself(source, tag)) continue;
    const end = source.indexOf('</form>', match.index);
    const body = source.slice(match.index + tag.length, end === -1 ? undefined : end);
    const typed = Array.from(body.matchAll(/<(input|textarea|select)\b/g)).some((field) => {
      const fieldTag = openingTag(body, field.index);
      if (/type="(hidden|file|password)"/.test(fieldTag)) return false;
      return !/\b(value|checked)=\{/.test(fieldTag);
    });
    if (typed) lines.push(source.slice(0, match.index).split('\n').length);
  }
  return lines;
}

describe('a form with something typed in it', () => {
  const forgetful = files.flatMap((file) =>
    file in CLEARED_ON_PURPOSE
      ? []
      : forgetfulForms(readFileSync(file, 'utf8')).map((line) => `${file}:${line}`),
  );

  it('saves through useKeptForm or useEntryForm, not action alone', () => {
    expect(forgetful).toEqual([]);
  });

  it('is still found where this test excuses a file', () => {
    for (const file of Object.keys(CLEARED_ON_PURPOSE)) {
      expect(forgetfulForms(readFileSync(file, 'utf8')).length, file).toBeGreaterThan(0);
    }
  });

  it('tells a typed field from a hidden or controlled one', () => {
    const source = `
      <form action={save}><input type="hidden" name="id" value={id} /><button /></form>
      <form action={save}><input name="reason" required /></form>
      <form action={save}><input name="a" value={a} onChange={(e) => set(e.target.value)} /></form>
      <form {...form}><input name="reason" /></form>
      <form action={save} onSubmit={onSubmit}><input name="email" /></form>
      <form action={save} onSubmit={(e) => e.stopPropagation()}><input name="brand" /></form>
      <form method="get" action={address}><input name="q" /></form>`;
    expect(forgetfulForms(source)).toEqual([3, 7]);
  });
});
