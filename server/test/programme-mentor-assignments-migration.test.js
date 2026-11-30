const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const migration = readFileSync(
  path.resolve(__dirname, '../migrations/008_programme_mentor_assignments.sql'),
  'utf8',
);

test('mentor assignments are additive, separate from memberships, and retain lifecycle history', () => {
  assert.match(migration, /CREATE TABLE programme_mentor_assignments/);
  for (const status of ['pending', 'accepted', 'declined', 'cancelled', 'ended']) {
    assert.ok(migration.includes(`'${status}'`));
  }
  assert.match(migration, /REFERENCES programmes\(id\) ON DELETE RESTRICT/);
  assert.match(migration, /REFERENCES mentor_profiles\(user_id\) ON DELETE RESTRICT/);
  assert.match(migration, /REFERENCES programme_staff_assignments\(programme_id, staff_user_id\) ON DELETE RESTRICT/);
  assert.match(migration, /responded_at TIMESTAMPTZ/);
  assert.match(migration, /status IN \('accepted', 'declined', 'ended'\)\) = \(responded_at IS NOT NULL\)/);
  assert.match(migration, /cancelled_at TIMESTAMPTZ/);
  assert.match(migration, /ended_at TIMESTAMPTZ/);
  assert.match(migration, /programme_mentor_assignment_history_immutable/);
  assert.match(migration, /BEFORE TRUNCATE ON programme_mentor_assignments/);
  assert.match(migration, /programme_mentor_assignment_history_truncate/);
  assert.doesNotMatch(migration, /DELETE FROM programme_participants/);
  assert.doesNotMatch(migration, /INSERT INTO programme_participants\s*\([^)]*\)\s*SELECT/i);
  assert.doesNotMatch(migration, /TRUNCATE\s+(?:TABLE\s+)?programme_participant/i);
  assert.doesNotMatch(migration, /DROP TABLE/i);
});

test('only one pending or accepted assignment exists per programme and Mentor', () => {
  assert.match(
    migration,
    /CREATE UNIQUE INDEX programme_mentor_assignment_pair_open_unique[\s\S]*?WHERE status IN \('pending', 'accepted'\);/,
  );
  assert.match(migration, /programme_mentor_assignment_status_transition/);
  assert.match(migration, /programme_mentor_assignment_identity_immutable/);
});

test('acceptance synchronizes active membership transactionally without creating mentorship records', () => {
  assert.match(migration, /AFTER UPDATE OF status ON programme_mentor_assignments/);
  assert.match(migration, /OLD\.status = 'pending' AND NEW\.status = 'accepted'/);
  assert.match(migration, /INSERT INTO programme_participants/);
  assert.match(migration, /OLD\.status = 'accepted' AND NEW\.status = 'ended'/);
  assert.match(migration, /SET status = 'removed'/);
  assert.match(migration, /programme_mentor_membership_requires_accepted_assignment/);
  assert.match(migration, /programme_mentor_membership_requires_assignment_end/);
  assert.doesNotMatch(migration, /INSERT INTO mentorship_relationships|INSERT INTO mentorship_requests|DELETE FROM mentorship_sessions/);
  assert.match(migration, /programme_mentor_assignment_has_active_work/);
  assert.match(migration, /pg_advisory_xact_lock\(734205, 5\)/);
});
