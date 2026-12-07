// Configuration-only checks. Does not run containers or change Coolify settings.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { readFileSync, writeFileSync, mkdtempSync, unlinkSync, rmdirSync } = require('node:fs');
const { resolve, join } = require('node:path');
const { tmpdir } = require('node:os');
const root = resolve(__dirname, '..');
const env = { ...process.env };
for (const line of readFileSync(join(root, '.env.mirror.example'), 'utf8').split(/\r?\n/)) {
  const match = /^([A-Z_]+)=/.exec(line);
  if (match) delete env[match[1]];
}
function render(source) {
  const directory = mkdtempSync(join(tmpdir(), '3x-primary-network-check-'));
  const file = join(directory, 'compose.yml');
  // Coolify consumes this extension before native Compose. Exclude ONLY this
  // known key for CLI validation; never claim this exercises the full parser.
  writeFileSync(file, source.replace(/^    exclude_from_hc: true\r?\n/gm, ''));
  try {
    return JSON.parse(execFileSync('docker', ['compose', '--project-directory', root, '-p', 'primary-network-check',
      '--env-file', join(root, '.env.mirror.example'), '-f', file, 'config', '--format', 'json'], { env, encoding: 'utf8' }));
  } finally { unlinkSync(file); rmdirSync(directory); }
}
const current = render(readFileSync(join(root, 'docker-compose.coolify.yml'), 'utf8'));
assert.deepEqual(Object.keys(current.services).sort(), ['admin', 'api', 'bootstrap-admin', 'metadata-worker', 'migrate', 'redis', 'worker']);
assert.equal(current.networks.coolify.external, true);
assert.equal(current.networks.coolify.name, 'coolify');
assert.equal(current.networks.primary_internal.name, 'primary-network-check_primary_internal');
for (const [name, service] of Object.entries(current.services)) {
  assert.ok(Object.hasOwn(service.networks, 'coolify'), `${name} must retain shared network access`);
  assert.ok(!service.ports?.length, `${name} must not expose host ports`);
  assert.deepEqual(Object.keys(service.networks).sort(), ['admin', 'api'].includes(name) ? ['coolify', 'primary_internal'] : ['coolify']);
}
assert.deepEqual(current.services.redis.networks.coolify.aliases, ['3x-storage-shared-redis']);
assert.deepEqual(current.services.api.networks.primary_internal.aliases, ['primary-api-internal']);
assert.ok(!current.services.api.networks.coolify?.aliases?.includes('primary-api-internal'));
for (const name of ['api', 'worker']) assert.equal(current.services[name].environment.REDIS_URL, 'redis://3x-storage-shared-redis:6379/0');
for (const name of ['api', 'admin']) assert.equal(current.services[name].build.args.INTERNAL_API_URL, 'http://primary-api-internal:4000');
assert.equal(current.services.admin.environment.API_URL, 'http://primary-api-internal:4000');
assert.deepEqual(Object.keys(current.volumes).sort(), ['redis_data', 'worker_tmp']);
assert.equal(current.services.redis.volumes[0].source, 'redis_data');
assert.equal(current.services.redis.volumes[0].target, '/data');

if (process.argv[2] === '--baseline') {
  const before = render(readFileSync(resolve(process.argv[3]), 'utf8'));
  function withoutIntendedChanges(config) {
    delete config.networks;
    for (const [name, service] of Object.entries(config.services)) {
      delete service.networks;
      if (['api', 'admin'].includes(name) && service.build.args) {
        delete service.build.args.INTERNAL_API_URL;
        if (!Object.keys(service.build.args).length) delete service.build.args;
      }
      if (['api', 'worker'].includes(name)) service.environment.REDIS_URL = 'redis://redis:6379/0';
      if (name === 'admin') service.environment.API_URL = 'http://api:4000';
    }
    return config;
  }
  assert.deepEqual(withoutIntendedChanges(current), withoutIntendedChanges(before), 'Only reviewed network/internal URL changes are permitted');
}
console.log('PASS: primary shared Redis alias, private API routing, all seven services, unchanged volume sources and explicit shared-network membership');
