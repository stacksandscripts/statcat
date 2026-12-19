import { describe, expect, it } from 'vitest';
import {
  CONNECTION_LOST,
  isConnectionLost,
  keepOnLostConnection,
} from '../../components/form-connection';

describe('a save whose answer never arrives', () => {
  it('answers with the message, so the form and its key stay', async () => {
    const save = keepOnLostConnection<{ error?: string }>(async () => {
      throw new TypeError('Failed to fetch');
    }, CONNECTION_LOST);
    await expect(save({}, new FormData())).resolves.toEqual({ error: CONNECTION_LOST });
  });

  it('passes an error the server raised on to the error page', async () => {
    const raised = Object.assign(new Error('boom'), { digest: '123' });
    const save = keepOnLostConnection<{ error?: string }>(async () => {
      throw raised;
    }, CONNECTION_LOST);
    await expect(save({}, new FormData())).rejects.toBe(raised);
  });

  it('passes an answer through unchanged', async () => {
    const answer = { error: 'Enter a valid amount.' };
    const save = keepOnLostConnection<{ error?: string }>(async () => answer, CONNECTION_LOST);
    await expect(save({}, new FormData())).resolves.toBe(answer);
  });

  it('counts only a failed request as a lost connection', () => {
    expect(isConnectionLost(new TypeError('Load failed'))).toBe(true);
    expect(isConnectionLost(new Error('Cross-origin request rejected'))).toBe(false);
  });
});
