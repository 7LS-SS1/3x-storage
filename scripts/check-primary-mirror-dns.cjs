// Local Docker DNS fixtures only: no host ports, volumes, real DBs or credentials.
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
assert.match(JSON.parse(docker('context', 'inspect'))[0].Endpoints.docker.Host, /^npipe:/, 'Use a local Windows Docker context');
const suffix = randomUUID().slice(0, 8);
const networks = [], containers = [];
const image = 'node:22.22.0-bookworm-slim';
function network(kind) {
  const name = `3x-dns-fixture-${suffix}-${kind}`;
  docker('network', 'create', '--label', `3x.fixture=${suffix}`, name);
  networks.push(name);
  return name;
}
function run(kind, net, aliases, response, port = 4000) {
  const code = response
    ? `require('http').createServer((req,res)=>res.end(${JSON.stringify(response)})).listen(${port},'0.0.0.0')`
    : 'setInterval(()=>{},1000)';
  const id = docker('run', '-d', '--name', `3x-dns-fixture-${suffix}-${kind}`, '--label', `3x.fixture=${suffix}`,
    '--network', net, ...aliases.flatMap(alias => ['--network-alias', alias]), image, 'node', '-e', code);
  assert.match(id, /^[a-f0-9]{64}$/);
  containers.push(id);
  return id;
}
function attach(id, net, alias) { docker('network', 'connect', ...(alias ? ['--alias', alias] : []), net, id); }
function probe(id, host, expected, port = 4000) {
  const actual = docker('exec', id, 'node', '-e', `fetch('http://${host}:${port}',{signal:AbortSignal.timeout(5000)}).then(r=>r.text()).then(console.log).catch(()=>process.exitCode=1)`);
  assert.equal(actual, expected);
}
try {
  const shared = network('shared'), primary = network('primary'), mirror = network('mirror');
  const primaryApi = run('primary-api', primary, ['api', 'primary-api-internal'], 'PRIMARY');
  const mirrorApi = run('mirror-api', mirror, ['api', 'mirror-api-internal'], 'MIRROR');
  attach(primaryApi, shared, 'api'); attach(mirrorApi, shared, 'api');
  run('coolify-redis-stub', shared, ['redis', 'coolify-redis'], 'COOLIFY-REDIS-STUB', 6379);
  run('application-redis-stub', shared, ['redis', '3x-storage-shared-redis'], 'APP-REDIS-STUB', 6379);
  const primaryAdmin = run('primary-admin', primary, [], null);
  const mirrorAdmin = run('mirror-admin', mirror, [], null);
  attach(primaryAdmin, shared); attach(mirrorAdmin, shared);
  probe(primaryAdmin, 'primary-api-internal', 'PRIMARY');
  probe(mirrorAdmin, 'mirror-api-internal', 'MIRROR');
  probe(primaryApi, '3x-storage-shared-redis', 'APP-REDIS-STUB', 6379);
  probe(mirrorApi, '3x-storage-shared-redis', 'APP-REDIS-STUB', 6379);
  console.log('PASS: unique Redis and per-application API aliases select correct endpoints despite duplicate redis/api aliases on the shared network (HTTP stubs, not Redis protocol or Coolify parser tests)');
} finally {
  // Only IDs/names created by this invocation. Never delete any volume.
  for (const id of containers.reverse()) docker('rm', '-f', id);
  for (const name of networks.reverse()) docker('network', 'rm', name);
}
