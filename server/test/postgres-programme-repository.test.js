const assert = require('node:assert/strict');
const { test } = require('node:test');

const { createPostgresProgrammeRepository } = require('../src/postgres-programme-repository');

const staffId = '51000000-0000-4000-8000-000000000001';
const programmeId = '52000000-0000-4000-8000-000000000001';

test('programme repository exposes no invitation provisioning or acceptance methods', () => {
  const repository = createPostgresProgrammeRepository({});
  for (const method of [
    'consumeStaffInvitation',
    'acceptProgrammeInvitation',
    'provisionProgrammeInvitation',
    'createProgrammeAndInvitation',
  ]) {
    assert.equal(repository[method], undefined);
  }
});

test('programme repository scopes programme lists and dashboard queries to the session staff id', async () => {
  const queries = [];
  const pool = {
    async query(sql, values) {
      queries.push({ sql, values });
      if (/SELECT programme\.id, programme\.name, programme\.description/.test(sql)) {
        return { rows: [{ id: programmeId, name: 'Assigned' }] };
      }
      if (/WITH accessible AS/.test(sql) && /programmeCount/.test(sql)) {
        return { rows: [{ programmeCount: 1, menteeCount: 0, mentorCount: 0 }] };
      }
      return { rows: [] };
    },
  };
  const repository = createPostgresProgrammeRepository(pool);
  const result = await repository.getStaffDashboard(staffId);
  assert.equal(result.programmes[0].id, programmeId);
  const staffScopedQueries = queries.filter(({ sql }) => /programme_staff_assignments/.test(sql));
  assert.ok(staffScopedQueries.length >= 3);
  for (const query of staffScopedQueries) {
    assert.ok(query.values.includes(staffId));
    assert.match(query.sql, /assignment\.staff_user_id = \$1/);
    assert.match(query.sql, /assignment\.status = 'active'/);
  }
});

test('participant repository checks staff assignment, paginates, and selects no authentication data', async () => {
  const queries = [];
  const pool = {
    async query(sql, values) {
      queries.push({ sql, values });
      if (/SELECT programme\.id, programme\.name/.test(sql)) {
        return { rows: [{ id: programmeId, name: 'Assigned', status: 'active' }] };
      }
      if (/count\(\*\)::INTEGER AS total/.test(sql)) return { rows: [{ total: 25 }] };
      if (/membershipStatus/.test(sql)) return { rows: [{ id: 'participant-id', name: 'Grower' }] };
      return { rows: [] };
    },
  };
  const repository = createPostgresProgrammeRepository(pool);
  const result = await repository.listProgrammeParticipants(staffId, programmeId, {
    q: 'grower', role: 'mentee', status: 'active', page: 2, pageSize: 10,
  });
  assert.equal(result.total, 25);
  assert.equal(result.items[0].name, 'Grower');
  const pageQuery = queries.find(({ sql }) => /membershipStatus/.test(sql));
  assert.deepEqual(pageQuery.values, [programmeId, 'mentee', 'active', 'grower', 10, 10]);
  assert.doesNotMatch(pageQuery.sql, /password_hash|auth_sessions|account\.email|account\.phone/i);
});

test('programme membership assignment and status changes remain scoped to the signed-in staff member', async () => {
  const queries = [];
  const client = {
    async query(sql, values) {
      queries.push({ sql, values });
      if (/SELECT programme\.id/.test(sql)) return { rows: [{ id: programmeId }] };
      if (/SELECT participant\.participant_role AS role/.test(sql)) {
        return { rows: [{ role: 'mentee' }] };
      }
      if (/INSERT INTO programme_participants/.test(sql)) {
        return { rows: [{ id: 'participant-id', role: 'mentee', status: 'active' }] };
      }
      if (/UPDATE programme_participants/.test(sql)) {
        return { rows: [{ id: 'participant-id', role: 'mentee', status: 'removed' }] };
      }
      return { rows: [] };
    },
    release() {},
  };
  const pool = {
    async connect() { return client; },
    async query(sql, values) {
      queries.push({ sql, values });
      return { rows: [{ id: 'participant-id', role: 'mentee', status: 'removed' }] };
    },
  };
  const repository = createPostgresProgrammeRepository(pool);
  const assigned = await repository.assignProgrammeParticipant(
    staffId,
    programmeId,
    'grower@example.test',
    'mentee',
  );
  assert.equal(assigned.status, 'active');
  assert.deepEqual(queries[0], { sql: 'BEGIN', values: undefined });
  assert.deepEqual(queries[1].values, [staffId, programmeId]);
  assert.deepEqual(queries[2].values, [programmeId, 'grower@example.test', 'mentee', staffId]);
  assert.match(queries[2].sql, /account\.account_status = 'active'/);
  assert.match(queries[2].sql, /ON CONFLICT \(programme_id, participant_user_id\)/);
  assert.equal(queries[3].sql, 'COMMIT');

  const updated = await repository.updateProgrammeParticipantMembership(
    staffId,
    programmeId,
    'participant-id',
    'removed',
  );
  assert.equal(updated.status, 'removed');
  const updateQuery = queries.find(({ sql }) => /UPDATE programme_participants/.test(sql));
  assert.deepEqual(updateQuery.values, [staffId, programmeId, 'participant-id', 'removed']);
  assert.match(updateQuery.sql, /assignment\.staff_user_id = \$1/);
  assert.match(updateQuery.sql, /account\.account_status = 'active'/);
});

test('general participant updates reject Mentor membership changes without Migration 008', async () => {
  const queries = [];
  const client = {
    async query(sql, values) {
      queries.push({ sql, values });
      if (/SELECT participant\.participant_role AS role/.test(sql)) {
        return { rows: [{ role: 'mentor' }] };
      }
      return { rows: [] };
    },
    release() {},
  };
  const repository = createPostgresProgrammeRepository({
    async connect() { return client; },
  });

  for (const [status, code] of [
    ['active', 'MENTOR_ASSIGNMENT_REQUIRED'],
    ['removed', 'MENTOR_ASSIGNMENT_MUST_END'],
  ]) {
    queries.length = 0;
    await assert.rejects(
      repository.updateProgrammeParticipantMembership(staffId, programmeId, 'mentor-id', status),
      (error) => error.code === code,
    );
    assert.ok(queries.some(({ sql }) => /pg_advisory_xact_lock\(734205, 5\)/.test(sql)));
    assert.ok(queries.some(({ sql, values }) => (
      /programme_staff_assignments/.test(sql)
      && /participant\.programme_id = \$2/.test(sql)
      && values[0] === staffId
      && values[1] === programmeId
    )));
    assert.ok(queries.some(({ sql }) => sql === 'ROLLBACK'));
    assert.ok(!queries.some(({ sql }) => /UPDATE programme_participants/.test(sql)));
    assert.ok(!queries.some(({ sql }) => /programme_mentor_assignments/.test(sql)));
  }
});

test('Mentor acceptance and Staff ending use a transaction and the shared programme-scope lock', async () => {
  const queries = [];
  let status = 'pending';
  const client = {
    async query(sql, values) {
      queries.push({ sql, values });
      if (/SELECT assignment\.status/.test(sql)) return { rows: [{ status }] };
      if (/UPDATE programme_mentor_assignments/.test(sql)) {
        status = values[2];
        return { rows: [] };
      }
      if (/SELECT assignment\.id, assignment\.programme_id/.test(sql)) {
        return { rows: [{
          id: 'assignment-id',
          programmeId,
          mentorId: 'mentor-id',
          status,
          programmeName: 'Programme',
        }] };
      }
      return { rows: [] };
    },
    release() {},
  };
  const pool = { async connect() { return client; } };
  const repository = createPostgresProgrammeRepository(pool);

  const accepted = await repository.respondToMentorProgrammeAssignment('mentor-id', 'assignment-id', 'accepted');
  assert.equal(accepted.status, 'accepted');
  assert.equal(queries[0].sql, 'BEGIN');
  assert.match(queries[1].sql, /pg_advisory_xact_lock\(734205, 5\)/);
  assert.match(queries.find(({ sql }) => /UPDATE programme_mentor_assignments/.test(sql)).sql, /responded_by_user_id = \$2/);
  assert.equal(queries.at(-1).sql, 'COMMIT');

  queries.length = 0;
  const ended = await repository.updateProgrammeMentorAssignment(staffId, programmeId, 'assignment-id', 'ended');
  assert.equal(ended.status, 'ended');
  assert.equal(queries[0].sql, 'BEGIN');
  assert.match(queries[1].sql, /pg_advisory_xact_lock\(734205, 5\)/);
  assert.match(queries.find(({ sql }) => /SELECT assignment\.status/.test(sql)).sql, /assignment\.programme_id = \$3/);
  assert.match(queries.find(({ sql }) => /UPDATE programme_mentor_assignments/.test(sql)).sql, /programme_id = \$4/);
  assert.equal(queries.at(-1).sql, 'COMMIT');
});

test('dashboard aggregates and recent activity exclude inactive participant accounts', async () => {
  const queries = [];
  const pool = {
    async query(sql, values) {
      queries.push({ sql, values });
      if (/programmeCount/.test(sql)) {
        return { rows: [{
          programmeCount: 1,
          menteeCount: 0,
          mentorCount: 0,
          activeRelationshipCount: 0,
          pendingRequestCount: 0,
          upcomingSessionCount: 0,
          completedGoalCount: 0,
          completedMilestoneCount: 0,
        }] };
      }
      return { rows: [] };
    },
  };
  const repository = createPostgresProgrammeRepository(pool);
  await repository.getStaffDashboard(staffId);

  const programmeCounts = queries.find(({ sql }) => /SELECT programme\.id, programme\.name, programme\.description/.test(sql));
  const summary = queries.find(({ sql }) => /programmeCount/.test(sql));
  const activity = queries.find(({ sql }) => /"relationshipId"/.test(sql));
  assert.equal((programmeCounts.sql.match(/account\.account_status = 'active'/g) ?? []).length, 2);
  assert.ok((summary.sql.match(/account_status = 'active'/g) ?? []).length >= 12);
  assert.ok((activity.sql.match(/account_status = 'active'/g) ?? []).length >= 6);
});

test('every Staff oversight query excludes inactive accounts for both participants', async () => {
  const queries = [];
  const pool = {
    async query(sql, values) {
      queries.push({ sql, values });
      if (/SELECT programme\.id, programme\.name, programme\.description, programme\.status/.test(sql)) {
        return { rows: [{ id: programmeId, name: 'Assigned', description: '', status: 'active' }] };
      }
      return { rows: [] };
    },
  };
  const repository = createPostgresProgrammeRepository(pool);
  await repository.getProgrammeOversight(staffId, programmeId);

  const oversightQueries = queries.slice(1);
  assert.equal(oversightQueries.length, 5);
  for (const { sql } of oversightQueries) {
    assert.match(sql, /mentor\.account_status = 'active'/);
    assert.match(sql, /mentee\.account_status = 'active'/);
  }
});

test('programme oversight remains available while optional Mentor-assignment migration is unapplied', async () => {
  const pool = {
    async query(sql) {
      if (/programme\.status = 'active'/.test(sql) && /programme_staff_assignments/.test(sql)) {
        return { rows: [{ id: programmeId, name: 'Assigned', description: '', status: 'active' }] };
      }
      if (/programme_mentor_assignments/.test(sql)) {
        throw Object.assign(new Error('relation "programme_mentor_assignments" does not exist'), { code: '42P01' });
      }
      return { rows: [] };
    },
  };
  const repository = createPostgresProgrammeRepository(pool);

  await assert.doesNotReject(repository.getProgrammeOversight(staffId, programmeId));
});
