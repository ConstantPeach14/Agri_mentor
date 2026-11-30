const assert = require('node:assert/strict');
const { test } = require('node:test');

const { optionsFrom, validParticipantRole, verifyDatabaseTarget } = require('../scripts/programme-operator');

test('operator CLI parses unique option/value pairs', () => {
  assert.deepEqual(optionsFrom([
    'assign-participant',
    '--programme-id',
    'programme-uuid',
    '--email',
    'mentor@example.test',
    '--role',
    'mentor',
  ]), {
    command: 'assign-participant',
    'programme-id': 'programme-uuid',
    email: 'mentor@example.test',
    role: 'mentor',
  });
  assert.throws(() => optionsFrom(['assign-participant', '--email']), /unique --name value pairs/);
  assert.throws(() => optionsFrom(['assign-participant', '--email', 'one', '--email', 'two']), /unique --name value pairs/);
  assert.throws(() => optionsFrom(['invite-staff', '--email', 'mentor@example.test']), /Use assign-participant/);
  assert.throws(() => optionsFrom(['create-programme', '--name', 'Programme']), /Use assign-participant/);
});

test('operator CLI requires both the configured host and database to be confirmed', () => {
  const databaseUrl = 'postgresql://operator@db.example.test/isolated_test?sslmode=require';
  assert.doesNotThrow(() => verifyDatabaseTarget(
    databaseUrl,
    'db.example.test',
    'isolated_test',
  ));
  assert.throws(() => verifyDatabaseTarget(databaseUrl, 'production.example.test', 'isolated_test'), /do not match/);
  assert.throws(() => verifyDatabaseTarget(databaseUrl, 'db.example.test', 'production'), /do not match/);
});

test('operator CLI cannot bypass Mentor assignment acceptance', () => {
  assert.equal(validParticipantRole('mentee'), 'mentee');
  assert.throws(() => validParticipantRole('mentor'), /Assign Mentors through the assignment acceptance workflow/);
});
