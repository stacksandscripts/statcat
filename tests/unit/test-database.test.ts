import { describe, expect, it } from 'vitest';
import { databaseName, testDatabaseProblems } from '../test-database';

/**
 * The rule that decides whether the test suites may touch a database.
 *
 * The suites turn off append-only guards, delete rows and seed accounts. They
 * used to do it to whatever .env named — on the install machine, the development
 * database on the machine production runs from. These pin the rule that stops
 * that: a "_test" database AND an explicit opt-in, never either alone.
 */

const TEST = {
  MIGRATION_DATABASE_URL: 'postgres://owner:pw@127.0.0.1:5432/statcat_test',
  DATABASE_URL: 'postgres://app:pw@127.0.0.1:5432/statcat_test',
  STATCAT_TEST_DATABASE: '1',
};

describe('testDatabaseProblems', () => {
  it('accepts a test database with the opt-in', () => {
    expect(testDatabaseProblems(TEST)).toEqual([]);
  });

  it('refuses the development database', () => {
    const problems = testDatabaseProblems({
      ...TEST,
      MIGRATION_DATABASE_URL: 'postgres://owner:pw@127.0.0.1:5432/statcat',
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/"statcat", which does not end in "_test"/);
  });

  it('refuses when only one of the two URLs points somewhere real', () => {
    // The runtime URL is what the app under test writes through; it matters as
    // much as the owner URL the setup uses.
    expect(
      testDatabaseProblems({ ...TEST, DATABASE_URL: 'postgres://app:pw@127.0.0.1/statcat' }),
    ).toHaveLength(1);
  });

  it('refuses a test database without the opt-in', () => {
    // A name alone is an accident waiting to happen.
    const problems = testDatabaseProblems({ ...TEST, STATCAT_TEST_DATABASE: undefined });
    expect(problems).toEqual(['STATCAT_TEST_DATABASE is not set to 1.']);
  });

  it('refuses the opt-in without a test database', () => {
    // And so is a flag alone.
    expect(
      testDatabaseProblems({
        STATCAT_TEST_DATABASE: '1',
        DATABASE_URL: 'postgres://app:pw@127.0.0.1/statcat',
      }),
    ).toHaveLength(1);
  });

  it('refuses when no database is named at all', () => {
    expect(testDatabaseProblems({ STATCAT_TEST_DATABASE: '1' })[0]).toMatch(/is set/);
  });

  it('does not accept a name that merely contains "test"', () => {
    for (const name of ['test', 'statcat_testing', 'test_statcat', 'statcat-test']) {
      expect(
        testDatabaseProblems({ ...TEST, DATABASE_URL: `postgres://a:b@h/${name}` }),
        name,
      ).toHaveLength(1);
    }
  });

  it('never repeats a connection string, which carries a password', () => {
    const problems = testDatabaseProblems({
      MIGRATION_DATABASE_URL: 'postgres://owner:s3cret-value@127.0.0.1/statcat',
    });
    expect(problems.join(' ')).not.toContain('s3cret-value');
  });
});

describe('databaseName', () => {
  it('reads the database from a connection string', () => {
    expect(databaseName('postgres://a:b@host:5432/statcat_test')).toBe('statcat_test');
  });

  it('returns null rather than guessing', () => {
    expect(databaseName('not a url')).toBeNull();
    expect(databaseName('postgres://a:b@host:5432/')).toBeNull();
  });
});
