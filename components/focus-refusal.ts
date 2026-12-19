/**
 * Where focus goes when a save is refused.
 *
 * A form's fields and its button are disabled while a save is pending, and a
 * disabled element loses focus: in an entry dialog it fell out to the page
 * behind, so a keyboard or screen-reader user was left on the page body with
 * the dialog still open and no word of what went wrong.
 *
 * The first field marked invalid (FieldError marks it) takes focus, so its
 * label, its state and its message are read together. A refusal with no field
 * of its own goes to the form's message, but only when focus was lost: a
 * person who has already moved on is not pulled back.
 */
export function focusRefusal(form: HTMLFormElement | null): void {
  if (!form) return;
  const invalid = form.querySelector<HTMLElement>(
    '[aria-invalid="true"]:not(:disabled), fieldset[data-invalid] input:not(:disabled)',
  );
  if (invalid) {
    invalid.focus();
    return;
  }
  const active = document.activeElement;
  const lost = !active || active === document.body || !active.isConnected;
  if (!lost) return;
  const scope = form.closest('dialog[open]') ?? form.parentElement ?? form;
  const message = scope.querySelector<HTMLElement>('[data-form-message]');
  if (message) message.focus();
}
