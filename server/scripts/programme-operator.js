const { Pool } = require('pg');
const { createDatabasePoolOptions } = require('../src/database-pool-options');
const { loadConfig } = require('../src/config');
const { createPostgresProgrammeRepository } = require('../src/postgres-programme-repository');

function optionsFrom(argv) {
  const [command, ...args] = argv;
  if (command !== 'assign-participant') {
    throw new Error('Use assign-participant.');
  }
  const options = { command };
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    if (!key.startsWith('--') || index + 1 >= args.length || options[key.slice(2)] !== undefined) {
      throw new Error('Use command options as unique --name value pairs.');
    }
    options[key.slice(2)] = args[index + 1];
  }
  return options;
}

function required(options, key) {
  const value = options[key]?.trim();
  if (!value) throw new Error(`Missing --${key}.`);
  return value;
}

function validEmail(value) {
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Enter a valid email address.');
  }
  return email;
}

function validParticipantRole(value) {
  if (value !== 'mentee') {
    throw new Error('Direct programme membership is only for Mentees. Assign Mentors through the assignment acceptance workflow.');
  }
  return value;
}

function verifyDatabaseTarget(databaseUrl, confirmedTarget, confirmedDatabase) {
  const database = new URL(databaseUrl);
  if (database.hostname !== confirmedTarget || database.pathname.slice(1) !== confirmedDatabase) {
    throw new Error('The confirmed host and database do not match DATABASE_URL.');
  }
}

async function main() {
  require('dotenv').config();
  const options = optionsFrom(process.argv.slice(2));
  const config = loadConfig();
  if (!config.databaseUrl) throw new Error('DATABASE_URL must be configured for operator provisioning.');
  const confirmedTarget = required(options, 'confirm-target');
  const confirmedDatabase = required(options, 'confirm-database');
  verifyDatabaseTarget(config.databaseUrl, confirmedTarget, confirmedDatabase);
  const repositoryPool = new Pool(createDatabasePoolOptions(config.databaseUrl, {
    max: 1,
    connectionTimeoutMillis: 5000,
  }));
  const repository = createPostgresProgrammeRepository(repositoryPool);
  try {
    if (options.command === 'assign-participant') {
      const programmeId = required(options, 'programme-id');
      const email = validEmail(required(options, 'email'));
      const role = validParticipantRole(required(options, 'role'));
      await repository.provisionParticipantMembership(programmeId, email, role);
      console.log(`Assigned ${role} membership to the selected programme.`);
      return;
    }
  } finally {
    await repositoryPool.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { optionsFrom, validParticipantRole, verifyDatabaseTarget };
