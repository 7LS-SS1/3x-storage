// Configuration-only: does not create containers, networks, volumes or jobs.
const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const assert = require('node:assert/strict');
const root = resolve(__dirname, '..');
const env = { ...process.env };
for (const line of readFileSync(resolve(root, '.env.mirror.example'), 'utf8').split(/\r?\n/)) {
  const match = /^([A-Z_]+)=/.exec(line);
  if (match) delete env[match[1]];
}
const render = project => JSON.parse(execFileSync('docker', ['compose', '--project-name', project, '--env-file', '.env.mirror.example', '-f', 'docker-compose.mirror.yml', 'config', '--format', 'json'], { cwd: root, env, encoding: 'utf8' }));
const a = render('mirror-check-a'), b = render('mirror-check-b');
assert.deepEqual(Object.keys(a.services).sort(), ['admin', 'api']);
assert.equal(Object.keys(a.volumes || {}).length, 0);
assert.notEqual(a.networks.default.name, b.networks.default.name);
assert.equal(a.networks.database.external, true);
assert.equal(a.networks.queues.external, true);
assert.equal(a.services.admin.environment.API_URL, 'http://mirror-api-internal:4000');
assert.deepEqual(a.services.api.networks.default.aliases, ['mirror-api-internal']);
assert.ok(!a.services.api.networks.database?.aliases?.includes('mirror-api-internal'));
assert.ok(!a.services.api.networks.queues?.aliases?.includes('mirror-api-internal'));
assert.deepEqual(Object.keys(a.services.admin.networks).sort(), ['database', 'default']);
assert.deepEqual(Object.keys(a.services.admin.depends_on), ['api']);
assert.ok(!a.services.api.depends_on);
assert.equal(a.services.api.environment.REDIS_URL, 'redis://verified-shared-redis-alias:6379/0');
for (const [name, service] of Object.entries(a.services)) {
  assert.equal(service.build.target, name);
  assert.equal(service.build.args.INTERNAL_API_URL, service === a.services.admin ? service.environment.API_URL : a.services.admin.environment.API_URL);
  assert.equal(service.restart, 'unless-stopped');
  assert.equal(service.read_only, true);
  assert.equal(service.logging.options['max-size'], '20m');
  assert.deepEqual(service.cap_drop, ['ALL']);
  assert.ok(service.security_opt.includes('no-new-privileges:true'));
  assert.ok(service.tmpfs.length > 0);
  assert.ok(!service.ports?.length && !service.volumes?.length && !service.container_name);
  assert.ok(!service.command && !service.entrypoint);
  assert.equal(service.environment.SESSION_COOKIE_NAME, '__Host-video_session');
  assert.ok(!Object.keys(service.environment).some(key => key.startsWith('BOOTSTRAP_')));
}
assert.ok(readFileSync(resolve(root, 'Dockerfile'), 'utf8').includes('ARG INTERNAL_API_URL=http://api:4000'));
console.log('PASS: mirror service scope, network isolation, private API build/runtime URL, shared queue endpoint, security and lifecycle configuration');
