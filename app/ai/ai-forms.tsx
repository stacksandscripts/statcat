'use client';

import { useActionState, useId, useState } from 'react';
import { ConfirmAction } from '@/components/confirm-action';
import { useKeptForm } from '@/components/use-kept-form';
import { ShopChoice, type ShopOption } from '@/app/users/user-forms';
import { SCOPE_CHOICES } from '@/lib/claude/scope-choices';
import { makeClaudeKeyAction, revokeClaudeKeyAction, type ClaudeFormState } from './actions';
import { FieldError } from '@/components/field-error';

const EMPTY: ClaudeFormState = {};

/** Where each computer keeps its key, named the same for Claude Code and Codex. */
const KEY_VARIABLE = 'STATCAT_AI_KEY';

/** Where the dashboard serves the bridge downloads (app/ai/bridge/[file]/route.ts). */
const BRIDGE_PATH = '/ai/bridge';

function Feedback({ state }: { state: ClaudeFormState }) {
  return (
    <>
      {state.error ? (
        <p className="error" role="alert">
          {state.error}
        </p>
      ) : null}
      {state.notice ? (
        <p className="success" role="status">
          {state.notice}
        </p>
      ) : null}
    </>
  );
}

const DAY_CHOICES = [
  [30, '30 days'],
  [90, '90 days'],
  [180, '180 days'],
  [366, 'A year (366 days)'],
] as const;

/** Copies a value to the clipboard and says so. */
function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="secondary"
      aria-label={label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 2000);
        } catch {
          setCopied(false);
        }
      }}
    >
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

/**
 * The key, shown once. Only its hash is kept, so a key closed without being
 * copied is simply revoked and made again; the page says so rather than
 * leaving the owner to find out.
 */
function OneTimeKey({
  made,
  address,
}: {
  made: NonNullable<ClaudeFormState['made']>;
  address: string | null;
}) {
  const url = address ?? 'https://<machine>.<tailnet>.ts.net:8443/mcp';
  const claudeCode = JSON.stringify(
    {
      mcpServers: {
        statcat: {
          type: 'http',
          url,
          headers: { Authorization: `Bearer \${${KEY_VARIABLE}}` },
        },
      },
    },
    null,
    2,
  );
  const codex = [
    '[mcp_servers.statcat]',
    `url = "${url}"`,
    `bearer_token_env_var = "${KEY_VARIABLE}"`,
  ].join('\n');
  const plugin = [
    'claude plugin marketplace add ./statcat',
    'claude plugin install statcat@statcat',
  ].join('\n');
  const other = [`Address: ${url}`, 'Header:  Authorization: Bearer <the key>'].join('\n');
  const command = [
    'command: node',
    'args:    /path/to/statcat-bridge.mjs',
    `env:     STATCAT_URL=${url}`,
    `         ${KEY_VARIABLE}=<the key>`,
  ].join('\n');
  return (
    <section className="claude-key-once" role="status" aria-label={`Key for ${made.label}`}>
      <p className="eyebrow">Shown once</p>
      <h3>Key for {made.label}</h3>
      <div className="claude-key-line">
        <input
          className="claude-key-value"
          readOnly
          value={made.token}
          aria-label="The new key"
          spellCheck={false}
          onFocus={(event) => event.currentTarget.select()}
        />
        <CopyButton value={made.token} label="Copy the key" />
      </div>
      <p className="muted small">
        Copy it now, straight into that computer’s settings as <code>{KEY_VARIABLE}</code>. It is
        not kept anywhere you can see it again, and it should never go in chat or email. Lost it?
        Revoke it below and make another.
      </p>
      <details className="claude-config">
        <summary>Claude Code plugin</summary>
        <p className="muted small">
          The connection and the Statcat skill in one. Download{' '}
          <a href={`${BRIDGE_PATH}/statcat-plugin.zip`}>the Statcat plugin</a> on that computer,
          unzip it in a folder where it can stay, and run these there. Claude Code asks for the
          address below and the key, and keeps the key in its own credential store. Use this or the
          settings below, not both.
        </p>
        <pre className="claude-config-code">{plugin}</pre>
        <CopyButton value={plugin} label="Copy the plugin commands" />
        <pre className="claude-config-code">{url}</pre>
        <CopyButton value={url} label="Copy the address for the plugin" />
      </details>
      <details className="claude-config">
        <summary>Claude Code settings for that computer</summary>
        <p className="muted small">
          Add this to <code>~/.claude.json</code> or a project’s <code>.mcp.json</code>. It reads
          the key from the environment, so the file holds no secret.
        </p>
        <pre className="claude-config-code">{claudeCode}</pre>
        <CopyButton value={claudeCode} label="Copy the Claude Code settings" />
      </details>
      <details className="claude-config">
        <summary>Codex settings for that computer</summary>
        <p className="muted small">
          Add this to <code>~/.codex/config.toml</code>. It reads the key from the environment, so
          the file holds no secret.
        </p>
        <pre className="claude-config-code">{codex}</pre>
        <CopyButton value={codex} label="Copy the Codex settings" />
      </details>
      <details className="claude-config">
        <summary>Any other MCP app</summary>
        <p className="muted small">
          Cline, Continue, Cursor, OpenCode, Goose and others, with whichever model they run: add an
          MCP server that connects over HTTP (streamable HTTP) to this address, and send the key in
          this header. Keep the key in the app’s secret settings or the environment if it offers
          one. An app that only starts a local command uses the bridge below.
        </p>
        <pre className="claude-config-code">{other}</pre>
        <CopyButton value={other} label="Copy the address and header" />
      </details>
      <details className="claude-config">
        <summary>Claude Desktop</summary>
        <p className="muted small">
          Download <a href={`${BRIDGE_PATH}/statcat.mcpb`}>the Statcat extension</a> on that
          computer and open it: Claude Desktop installs it and asks for the address and the key. It
          keeps the key in the computer’s keychain.
        </p>
        <pre className="claude-config-code">{url}</pre>
        <CopyButton value={url} label="Copy the address" />
      </details>
      <details className="claude-config">
        <summary>Apps that start a local command</summary>
        <p className="muted small">
          For an app that can only start a program, not connect to an address: download{' '}
          <a href={`${BRIDGE_PATH}/statcat-bridge.mjs`}>the bridge</a>, which needs Node 20 or
          later, and add it as a local (stdio) MCP server like this. It passes each call on to
          Statcat and keeps nothing.
        </p>
        <pre className="claude-config-code">{command}</pre>
        <CopyButton value={command} label="Copy the command" />
      </details>
      <details className="claude-config">
        <summary>The Statcat skill</summary>
        <p className="muted small">
          Statcat already tells every assistant its core rules when it connects. The skill adds a
          longer guide to common questions and drafts. The Claude Code plugin has it. For Claude
          Desktop, download <a href={`${BRIDGE_PATH}/statcat-skill.zip`}>the skill</a> and upload it
          in Claude Desktop’s skills settings. For Codex, unzip it into{' '}
          <code>~/.agents/skills/</code>.
        </p>
      </details>
    </section>
  );
}

/** Making a key: its name, the shops and things it reads, and how long it lasts. */
export function MakeKeyForm({
  shops,
  address,
}: {
  shops: readonly ShopOption[];
  address: string | null;
}) {
  const { state, pending, form } = useKeptForm(makeClaudeKeyAction, EMPTY);
  const id = useId();
  const errors = state.fieldErrors ?? {};
  return (
    <div className="stack">
      <form {...form} aria-busy={pending} aria-label="Make a key" className="stack claude-make">
        <div className="claude-make-row">
          <div className="field">
            <label htmlFor={`${id}-label`}>Name</label>
            <input
              id={`${id}-label`}
              name="label"
              maxLength={80}
              required
              autoComplete="off"
              placeholder="Office laptop"
              disabled={pending}
              aria-describedby={`${id}-label-help`}
              {...(errors.label ? { 'aria-invalid': true } : {})}
            />
            <p id={`${id}-label-help`} className="muted small">
              The computer or person it is for, so you know which to revoke.
            </p>
            <FieldError message={errors.label} />
          </div>
          <div className="field">
            <label htmlFor={`${id}-days`}>Lasts</label>
            <select id={`${id}-days`} name="days" defaultValue="90" disabled={pending}>
              {DAY_CHOICES.map(([days, name]) => (
                <option key={days} value={days}>
                  {name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <ShopChoice
          idPrefix={`${id}-key`}
          shops={shops}
          allShops={false}
          shopIds={[]}
          disabled={pending}
          error={errors.shops}
          help="The assistant reads only these shops, and never more than you can."
        />

        <fieldset className="entry-fieldset claude-scopes">
          <legend>What it may read</legend>
          <ul className="feature-choices" role="list">
            {SCOPE_CHOICES.map((choice) => (
              <li key={choice.scope} className="feature-choice">
                <input
                  id={`${id}-scope-${choice.scope}`}
                  type="checkbox"
                  name="scopes"
                  value={choice.scope}
                  defaultChecked={choice.on}
                  disabled={pending}
                  aria-describedby={`${id}-scope-${choice.scope}-help`}
                />
                <label htmlFor={`${id}-scope-${choice.scope}`}>{choice.name}</label>
                <p id={`${id}-scope-${choice.scope}-help`} className="muted small">
                  {choice.help}
                </p>
              </li>
            ))}
          </ul>
          <FieldError message={errors.scopes} />
        </fieldset>

        <div className="form-actions">
          <button type="submit" disabled={pending}>
            {pending ? 'Making…' : 'Make key'}
          </button>
        </div>
        <Feedback state={state} />
      </form>
      {state.made ? <OneTimeKey made={state.made} address={address} /> : null}
    </div>
  );
}

/** Revoking asks first, and asks why: the reason stays with the key. */
export function RevokeKeyForm({
  keyId,
  label,
  version,
}: {
  keyId: number;
  label: string;
  version: number;
}) {
  const [state, action, pending] = useActionState(revokeClaudeKeyAction, EMPTY);
  const id = `claude-revoke-${keyId}`;
  return (
    <div className="claude-revoke">
      <ConfirmAction
        trigger="Revoke"
        triggerClassName="ghost danger"
        title={`Revoke the key ${label}?`}
        confirm="Revoke key"
        cancel="Keep the key"
        action={action}
        pending={pending}
        formLabel={`Revoke ${label}`}
        fields={
          <>
            <input type="hidden" name="id" value={keyId} />
            <input type="hidden" name="version" value={version} />
            <div className="field claude-revoke-reason">
              <label htmlFor={`${id}-reason`}>Why</label>
              <input
                id={`${id}-reason`}
                name="reason"
                required
                maxLength={300}
                autoComplete="off"
                placeholder="Laptop replaced"
              />
            </div>
          </>
        }
      >
        <p>The next call with this key is refused. A revoked key cannot be used again.</p>
      </ConfirmAction>
      <Feedback state={state} />
    </div>
  );
}
