// Registers the bigint parser, so tests see the same values the app does.
import '../../lib/db/types.ts';
import { loadTestEnvironment } from '../test-database.ts';

// Integration tests talk to a real PostgreSQL — a test database, never the one
// in .env. They create and remove accounts and rows, so this refuses to start
// unless the target is a database ending in "_test" and STATCAT_TEST_DATABASE=1.
// CI supplies both directly; locally, `npm run test:db` creates the database
// and writes .env.test.
loadTestEnvironment();
