import { describe, expect, it } from 'vitest';
import {
  AuthorizationError,
  can,
  capabilitiesFor,
  require_,
  type Principal,
} from '@/lib/auth/authorize';

function principal(overrides: Partial<Principal> = {}): Principal {
  return {
    id: '11111111-1111-1111-1111-111111111111',
    email: 'member@test',
    displayName: null,
    role: 'member',
    status: 'active',
    mustChangePassword: false,
    ...overrides,
  };
}

describe('can', () => {
  it('lets a member record revenue', () => {
    const user = principal();
    expect(can(user, 'revenue:read')).toBe(true);
    expect(can(user, 'revenue:write')).toBe(true);
  });

  it('keeps writing off a credit sale for administrators and the owner', () => {
    // Members once held it. A write-off gives up money the shop is owed.
    expect(can(principal(), 'credit:write_off')).toBe(false);
    expect(can(principal({ role: 'admin' }), 'credit:write_off')).toBe(true);
    expect(can(principal({ role: 'owner' }), 'credit:write_off')).toBe(true);
  });

  it('lets nobody edit a closed period: there is no such capability', () => {
    for (const role of ['member', 'admin', 'owner'] as const) {
      expect([...capabilitiesFor(role)]).not.toContain('period:edit_closed');
    }
  });

  it('keeps correcting and voiding for administrators and the owner', () => {
    // Members once held both, beside every entry, and entries were changed
    // and voided by mistake.
    for (const capability of ['revenue:correct', 'revenue:void'] as const) {
      expect(can(principal(), capability)).toBe(false);
      expect(can(principal({ role: 'admin' }), capability)).toBe(true);
      expect(can(principal({ role: 'owner' }), capability)).toBe(true);
    }
  });

  it("keeps lending the shop's cash to administrators and the owner", () => {
    expect(can(principal(), 'loans:manage')).toBe(false);
    expect(can(principal({ role: 'admin' }), 'loans:manage')).toBe(true);
    expect(can(principal({ role: 'owner' }), 'loans:manage')).toBe(true);
  });

  it('keeps who was paid what to the owner alone', () => {
    // Migration 0032: an administrator correcting a salary would see whose
    // pay it was, so correcting one is the owner's too.
    expect(can(principal(), 'pay:read')).toBe(false);
    expect(can(principal({ role: 'admin' }), 'pay:read')).toBe(false);
    expect(can(principal({ role: 'owner' }), 'pay:read')).toBe(true);
  });

  it('keeps pay profiles (usual pay, shops, account) to the owner alone', () => {
    expect(can(principal(), 'pay:manage')).toBe(false);
    expect(can(principal({ role: 'admin' }), 'pay:manage')).toBe(false);
    expect(can(principal({ role: 'owner' }), 'pay:manage')).toBe(true);
  });

  it('keeps product cost to the owner, as a capability apart from pay', () => {
    expect(can(principal(), 'cost:read')).toBe(false);
    expect(can(principal({ role: 'admin' }), 'cost:read')).toBe(false);
    expect(can(principal({ role: 'owner' }), 'cost:read')).toBe(true);
  });

  it('gives the entry-by-entry export to administrators and the owner, not to a member', () => {
    expect(can(principal(), 'books:export')).toBe(false);
    expect(can(principal({ role: 'admin' }), 'books:export')).toBe(true);
    expect(can(principal({ role: 'owner' }), 'books:export')).toBe(true);
  });

  it('gives recording money in that is not a sale to administrators and the owner', () => {
    expect(can(principal(), 'money-in:write')).toBe(false);
    expect(can(principal({ role: 'admin' }), 'money-in:write')).toBe(true);
    expect(can(principal({ role: 'owner' }), 'money-in:write')).toBe(true);
  });

  it('withholds administrative capabilities from a member', () => {
    const user = principal();
    for (const capability of ['period:close', 'period:reopen', 'users:manage'] as const) {
      expect(can(user, capability)).toBe(false);
    }
  });

  it('grants an administrator everything a member has, and more', () => {
    const admin = principal({ role: 'admin' });
    for (const capability of capabilitiesFor('member')) {
      expect(can(admin, capability)).toBe(true);
    }
    expect(can(admin, 'period:close')).toBe(true);
  });

  it('withholds account management from an administrator', () => {
    // Adding an account grants access to everything else, including the ability
    // to grant it again, so it is the owner's alone. Administrators keep every
    // operational capability.
    const admin = principal({ role: 'admin' });
    expect(can(admin, 'users:manage')).toBe(false);
    expect(can(admin, 'period:reopen')).toBe(true);
    expect(can(admin, 'backups:read')).toBe(true);
  });

  it('grants the owner everything an administrator has, plus account management', () => {
    const owner = principal({ role: 'owner' });
    for (const capability of capabilitiesFor('admin')) {
      expect(can(owner, capability)).toBe(true);
    }
    expect(can(owner, 'users:manage')).toBe(true);
  });

  it('refuses an inactive owner everything, so deactivation is not a demotion', () => {
    const inactiveOwner = principal({ role: 'owner', status: 'inactive' });
    for (const capability of capabilitiesFor('owner')) {
      expect(can(inactiveOwner, capability)).toBe(false);
    }
  });

  it('refuses an inactive user everything, regardless of role', () => {
    // Deactivation is a full revocation, not a demotion to member.
    const inactiveAdmin = principal({ role: 'admin', status: 'inactive' });
    for (const capability of capabilitiesFor('admin')) {
      expect(can(inactiveAdmin, capability)).toBe(false);
    }
  });

  it('refuses an absent principal', () => {
    expect(can(null, 'revenue:read')).toBe(false);
  });
});

describe('require_', () => {
  it('returns the principal when permitted', () => {
    const user = principal();
    expect(require_(user, 'revenue:write')).toBe(user);
  });

  it('throws for a capability the role lacks', () => {
    expect(() => require_(principal(), 'users:manage')).toThrow(AuthorizationError);
  });

  it('throws for an anonymous caller', () => {
    expect(() => require_(null, 'revenue:read')).toThrow(AuthorizationError);
  });
});

describe('account capabilities are split by what they actually grant', () => {
  const member = principal();
  const admin = principal({ role: 'admin' });
  const owner = principal({ role: 'owner' });

  it('keeps creating and promoting accounts with the owner alone', () => {
    // Creating an account hands out everything else, including the ability to
    // hand it out again, so it is not an administrator's to do.
    expect(can(member, 'users:manage')).toBe(false);
    expect(can(admin, 'users:manage')).toBe(false);
    expect(can(owner, 'users:manage')).toBe(true);
  });

  it('lets an administrator see the accounts and cut one off', () => {
    // Revoking access is the urgent case. Being unable to do it quickly is
    // worse than an administrator being able to do it at all.
    for (const capability of ['users:read', 'users:suspend'] as const) {
      expect(can(member, capability)).toBe(false);
      expect(can(admin, capability)).toBe(true);
      expect(can(owner, capability)).toBe(true);
    }
  });

  it('gives a member none of them', () => {
    for (const capability of ['users:read', 'users:manage', 'users:suspend'] as const) {
      expect(can(member, capability)).toBe(false);
    }
  });

  it('still refuses an inactive owner every account capability', () => {
    const suspended = principal({ role: 'owner', status: 'inactive' });
    for (const capability of ['users:read', 'users:manage', 'users:suspend'] as const) {
      expect(can(suspended, capability)).toBe(false);
    }
  });
});

describe('reference data is split by what the change actually touches', () => {
  const member = principal();
  const admin = principal({ role: 'admin' });
  const owner = principal({ role: 'owner' });

  it('lets a member rename and retire, because neither rewrites the books', () => {
    // *_source_text records what each row was called when it was written, so
    // renaming a buyer changes the list without changing what happened.
    expect(can(member, 'reference:edit')).toBe(true);
    expect(can(admin, 'reference:edit')).toBe(true);
    expect(can(owner, 'reference:edit')).toBe(true);
  });

  it('keeps merging with an administrator', () => {
    // Merging repoints rows, including ones inside closed periods, which
    // enforce_closed_period refuses for a member regardless of the interface.
    expect(can(member, 'reference:merge')).toBe(false);
    expect(can(admin, 'reference:merge')).toBe(true);
    expect(can(owner, 'reference:merge')).toBe(true);
  });

  it('refuses both to an inactive administrator', () => {
    const suspended = principal({ role: 'admin', status: 'inactive' });
    expect(can(suspended, 'reference:edit')).toBe(false);
    expect(can(suspended, 'reference:merge')).toBe(false);
  });
});
