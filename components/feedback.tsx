/**
 * The answer to a settings-style save, under its form: the refusal, or a line
 * saying what was done. Six forms files each carried a copy of this.
 *
 * `tone` is how the good news reads: "notice" is the bordered slip the
 * settings, shops, accounts and lists pages use; "success" is the plain green
 * line the AI access and Bank pages use. An entry form that saves into a shop
 * uses FormMessage instead, which also names the shop.
 */
export function Feedback({
  state,
  tone = 'notice',
}: {
  state: { readonly error?: string | undefined; readonly notice?: string | undefined };
  tone?: 'notice' | 'success';
}) {
  return (
    <>
      {state.error ? (
        <p className="error" role="alert">
          {state.error}
        </p>
      ) : null}
      {state.notice ? (
        <p className={tone} role="status">
          {state.notice}
        </p>
      ) : null}
    </>
  );
}
