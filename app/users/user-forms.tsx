'use client';

import { ControlledCheckbox, ControlledSelect } from '@/components/controlled';
import {
  startTransition,
  useActionState,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { useFormReset } from '@/components/use-form-reset';
import { useKeptForm } from '@/components/use-kept-form';
import { ConfirmAction } from '@/components/confirm-action';
import { countOf } from '@/lib/count';
import {
  inviteAction,
  resetLinkAction,
  revokeSessionAction,
  roleAction,
  shopsAction,
  statusAction,
  type UserFormState,
} from './actions';
import { FieldError } from '@/components/field-error';
import { Feedback } from '@/components/feedback';

const INITIAL: UserFormState = {};

/** A shop that can be given to an account. */
export interface ShopOption {
  readonly id: number;
  readonly name: string;
  readonly retired: boolean;
}

/**
 * Which shops someone works at: every shop, including ones added later, or
 * the shops ticked (migration 0018). Ticking "Every shop" sets the others
 * aside, so what is saved is what the form shows.
 */
export function ShopChoice({
  idPrefix,
  shops,
  allShops,
  shopIds,
  disabled,
  error,
  quietLegend = false,
  help = 'They see and record only in the shops they work at.',
}: {
  idPrefix: string;
  shops: readonly ShopOption[];
  allShops: boolean;
  shopIds: readonly number[];
  disabled: boolean;
  error?: string | undefined;
  /** Where a heading above already says "Shops", the legend is for screen readers only. */
  quietLegend?: boolean;
  /** What the choice means, said under the list. */
  help?: string;
}) {
  const [every, setEvery] = useState(allShops);
  const fieldset = useRef<HTMLFieldSetElement>(null);
  // Goes with the shops' own boxes when the form is cleared after a save.
  useFormReset(fieldset, () => setEvery(allShops));
  return (
    <fieldset
      ref={fieldset}
      className="entry-fieldset account-shops"
      aria-describedby={`${idPrefix}-shops-help`}
    >
      <legend className={quietLegend ? 'visually-hidden' : undefined}>Shops</legend>
      <ul className="feature-choices" role="list">
        <li className="feature-choice">
          <ControlledCheckbox
            id={`${idPrefix}-all-shops`}
            name="allShops"
            checked={every}
            onChange={(event) => setEvery(event.currentTarget.checked)}
            disabled={disabled}
            aria-describedby={`${idPrefix}-all-shops-help`}
          />
          <label htmlFor={`${idPrefix}-all-shops`}>Every shop</label>
          <p id={`${idPrefix}-all-shops-help`} className="muted small">
            Including shops added later.
          </p>
        </li>
        {shops.map((shop) => (
          <li key={shop.id} className="feature-choice">
            <input
              id={`${idPrefix}-shop-${shop.id}`}
              type="checkbox"
              name="shops"
              value={shop.id}
              defaultChecked={shopIds.includes(shop.id)}
              disabled={disabled || every}
            />
            <label htmlFor={`${idPrefix}-shop-${shop.id}`}>
              {shop.name}
              {shop.retired ? <span className="muted"> · Retired</span> : null}
            </label>
          </li>
        ))}
      </ul>
      <p id={`${idPrefix}-shops-help`} className="muted small">
        {help}
      </p>
      <FieldError message={error} />
    </fieldset>
  );
}

/**
 * A link is shown once and cannot be recovered.
 *
 * Only its hash is stored, so if this is closed without copying it the remedy
 * is to issue another — which is cheap, and worth saying plainly rather than
 * letting someone discover it.
 */
function OneTimeLink({ state }: { state: UserFormState }) {
  if (!state.link) return null;
  return (
    <div className="panel" role="status">
      <div className="panel-body">
        <p>
          <strong>Link for {state.linkFor}</strong>
        </p>
        <p className="code-line">{state.link}</p>
        <p className="muted small">
          Copy it now — it is shown once and cannot be recovered. Give it to them directly; nothing
          is emailed. It works once and then expires.
        </p>
      </div>
    </div>
  );
}

export function InviteForm({ shops }: { shops: readonly ShopOption[] }) {
  const [state, formAction, pending] = useActionState(inviteAction, INITIAL);
  const [role, setRole] = useState('member');
  const ref = useRef<HTMLFormElement>(null);

  // Cleared only once the account is made: a refusal (no shop ticked, an email
  // already in use) keeps what was typed, so it is fixed rather than retyped.
  const [reply, setReply] = useState(state);
  if (state !== reply) {
    setReply(state);
    if (state.link) setRole('member');
  }
  useEffect(() => {
    if (state.link) ref.current?.reset();
  }, [state]);

  // Given `action={...}` alone, React clears the form whenever its action
  // finishes, refused or not. Submitting from onSubmit does not; `action`
  // stays so the form still works before the page's script has loaded.
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    startTransition(() => formAction(formData));
  }

  return (
    <>
      <form
        ref={ref}
        action={formAction}
        onSubmit={onSubmit}
        aria-busy={pending}
        className="fields invite-fields"
        aria-label="Add an account"
      >
        <div className="field">
          <label htmlFor="invite-email">Email</label>
          <input
            id="invite-email"
            name="email"
            type="email"
            required
            maxLength={320}
            disabled={pending}
          />
          <FieldError message={state.fieldErrors?.email} />
        </div>

        <div className="field">
          <label htmlFor="invite-name">Name</label>
          <input id="invite-name" name="displayName" maxLength={120} disabled={pending} />
          <FieldError message={state.fieldErrors?.displayName} />
        </div>

        <div className="field">
          <label htmlFor="invite-role">Role</label>
          <ControlledSelect
            id="invite-role"
            name="role"
            value={role}
            onChange={(event) => setRole(event.currentTarget.value)}
            required
            disabled={pending}
          >
            <option value="member">Member</option>
            <option value="admin">Administrator</option>
            <option value="owner">Owner</option>
          </ControlledSelect>
        </div>

        {role === 'owner' ? (
          <p className="muted small account-shops-owner">An owner works in every shop.</p>
        ) : (
          <ShopChoice
            // A new account starts the choice afresh.
            key={state.link ?? 'new'}
            idPrefix="invite"
            shops={shops}
            // With one shop there is nothing to choose between.
            allShops={shops.length === 1}
            shopIds={[]}
            disabled={pending}
            error={state.fieldErrors?.shops}
          />
        )}

        <div className="form-actions">
          <button type="submit" disabled={pending}>
            {pending ? 'Creating…' : 'Create and get a link'}
          </button>
          <p className="muted small">Nothing is emailed. You pass the link on yourself.</p>
        </div>
      </form>

      <Feedback state={state} />
      <OneTimeLink state={state} />
    </>
  );
}

export function ResetLinkForm({ userId, email }: { userId: string; email: string }) {
  const [state, formAction, pending] = useActionState(resetLinkAction, INITIAL);

  return (
    <>
      <form action={formAction} className="inline-form" aria-label={`Issue a link for ${email}`}>
        <input type="hidden" name="userId" value={userId} />
        <input type="hidden" name="email" value={email} />
        <button type="submit" className="secondary" disabled={pending}>
          {pending ? 'Issuing…' : 'Issue a new link'}
        </button>
      </form>
      <Feedback state={state} />
      <OneTimeLink state={state} />
    </>
  );
}

export function RoleForm({ userId, role }: { userId: string; role: string }) {
  const { state, pending, form } = useKeptForm(roleAction, INITIAL);

  return (
    <>
      {/* Keyed by the role: a select keeps the choice it was first drawn
          with, so after a change it would go back to the old role. */}
      <form key={role} {...form} className="inline-form" aria-label="Change role">
        <input type="hidden" name="userId" value={userId} />
        <select
          id={`role-${userId}`}
          name="role"
          aria-label="Role"
          defaultValue={role}
          disabled={pending}
        >
          <option value="member">Member</option>
          <option value="admin">Administrator</option>
          <option value="owner">Owner</option>
        </select>
        <button type="submit" className="secondary" disabled={pending}>
          {pending ? 'Saving…' : 'Change role'}
        </button>
      </form>
      <Feedback state={state} />
    </>
  );
}

export function ShopsForm({
  userId,
  shops,
  allShops,
  shopIds,
}: {
  userId: string;
  shops: readonly ShopOption[];
  allShops: boolean;
  shopIds: readonly number[];
}) {
  const { state, pending, form } = useKeptForm(shopsAction, INITIAL);

  return (
    <>
      <form {...form} className="fields" aria-label="Change shops">
        <input type="hidden" name="userId" value={userId} />
        <ShopChoice
          // Redrawn from what was saved, while the notice saying so stays.
          key={`${allShops}-${shopIds.join(',')}`}
          idPrefix={`account-${userId}`}
          quietLegend
          shops={shops}
          allShops={allShops}
          shopIds={shopIds}
          disabled={pending}
          error={state.fieldErrors?.shops}
        />
        <div className="form-actions">
          <button type="submit" className="secondary" disabled={pending}>
            {pending ? 'Saving…' : 'Save shops'}
          </button>
        </div>
      </form>
      <Feedback state={state} />
    </>
  );
}

export function StatusForm({
  userId,
  name,
  status,
  isSelf,
  mayRestore,
  activeSessions,
}: {
  userId: string;
  /** Who this is, for the question asked before suspending. */
  name: string;
  status: string;
  isSelf: boolean;
  /** Restoring access is the owner's; the database refuses anyone else. */
  mayRestore: boolean;
  activeSessions: number;
}) {
  const [state, formAction, pending] = useActionState(statusAction, INITIAL);
  const suspending = status === 'active';

  if (!suspending && !mayRestore) {
    return (
      <>
        <p className="muted small">Only the owner can restore access.</p>
        <Feedback state={state} />
      </>
    );
  }

  const fields = (
    <>
      <input type="hidden" name="userId" value={userId} />
      <input type="hidden" name="status" value={suspending ? 'inactive' : 'active'} />
    </>
  );

  return (
    <>
      {suspending ? (
        <div className="inline-form">
          {/* Taking access away asks first; giving it back does not. */}
          <ConfirmAction
            trigger="Suspend access"
            title={`Suspend ${name}?`}
            confirm={`Suspend ${name}`}
            cancel="Keep access"
            action={formAction}
            pending={pending}
            fields={fields}
            disabled={isSelf}
            formLabel="Suspend this account"
          >
            <p>
              {activeSessions > 0
                ? `They are signed out straight away (${countOf(activeSessions, 'active session')} will end)`
                : 'They are not signed in now'}
              , and they cannot sign in again until{' '}
              {mayRestore ? 'you restore' : 'an owner restores'} their access.
            </p>
            <p className="muted small">
              Nothing they recorded is changed or removed. The account stays in the list as
              Suspended.
            </p>
          </ConfirmAction>
          {isSelf ? (
            <span className="muted small">You cannot suspend your own account.</span>
          ) : null}
        </div>
      ) : (
        <form action={formAction} className="inline-form" aria-label="Restore this account">
          {fields}
          <button type="submit" className="secondary" disabled={pending}>
            {pending ? 'Restoring…' : 'Restore access'}
          </button>
        </form>
      )}
      <Feedback state={state} />
    </>
  );
}

export function RevokeSessionForm({
  userId,
  sessionId,
  name,
}: {
  userId: string;
  sessionId: number;
  /** Whose session it is, for the question asked before ending it. */
  name: string;
}) {
  const [state, formAction, pending] = useActionState(revokeSessionAction, INITIAL);

  return (
    <>
      <div className="inline-form">
        <ConfirmAction
          trigger="End session"
          title={`End this session for ${name}?`}
          confirm="End the session"
          cancel="Leave it signed in"
          action={formAction}
          pending={pending}
          formLabel={`End session ${sessionId}`}
          fields={
            <>
              <input type="hidden" name="userId" value={userId} />
              <input type="hidden" name="sessionId" value={sessionId} />
            </>
          }
        >
          <p>That device is signed out straight away and has to sign in again.</p>
          <p className="muted small">The account itself stays active.</p>
        </ConfirmAction>
      </div>
      <Feedback state={state} />
    </>
  );
}
