// Destructive lifecycle checks are restricted to explicitly named LOCAL fixtures.
// Never substitute production projects/ports. Provision fixtures as documented in
// the audit; storage is a local HTTP stub, not R2.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { tmpdir } = require('node:os');
const { resolve, join } = require('node:path');
const fixtureDirectory = resolve(process.env.MIRROR_FIXTURE_DIRECTORY || join(tmpdir(), '3x-mirror-runtime'));
if (process.argv[2] !== '--local-fixtures-only') throw new Error('Pass --local-fixtures-only for the isolated fixture projects');
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const context = JSON.parse(docker('context', 'inspect'))[0];
assert.match(context.Endpoints.docker.Host, /^npipe:/, 'This Windows fixture check requires a local named-pipe Docker context');
function container(project, service) {
  const ids = docker('ps', '-q', '--filter', `label=com.docker.compose.project=${project}`, '--filter', `label=com.docker.compose.service=${service}`).split(/\s+/).filter(Boolean);
  assert.equal(ids.length, 1, `One running ${project}/${service} required`);
  return ids[0];
}
const apiA = container('3x-mirror-runtime-a', 'api');
const apiB = container('3x-mirror-runtime-b', 'api');
const adminA = container('3x-mirror-runtime-a', 'admin');
const adminB = container('3x-mirror-runtime-b', 'admin');
const databaseGuard = `const u=new URL(process.env.DATABASE_URL);if(u.hostname!=='mirror-test-postgres'||u.pathname!=='/mirror_test')throw Error('Not fixture DB');`;
for (const id of [apiA, apiB, adminA, adminB]) docker('exec', id, 'node', '-e', databaseGuard);
const seed = JSON.parse(docker('exec', apiA, 'node', '-e', `${databaseGuard}
const {PrismaClient}=require('@prisma/client');const argon2=require('argon2');const {randomUUID}=require('crypto');const p=new PrismaClient();
(async()=>{const suffix=randomUUID();const passwordHash=await argon2.hash('Mirror-fixture-password!');const staff=await p.user.create({data:{email:suffix+'-staff@example.test',name:'Mirror fixture staff',role:'STAFF',passwordHash}});const admin=await p.user.create({data:{email:suffix+'-admin@example.test',name:'Mirror fixture admin',role:'ADMIN',passwordHash}});const video=await p.video.create({data:{title:'Mirror fixture',uploadedById:staff.id}});console.log(JSON.stringify({staff:staff.email,admin:admin.email,videoId:video.id}));})().finally(()=>p.$disconnect()).catch(()=>process.exitCode=1);
`));
const endpoints = {
  a: { base: 'http://127.0.0.1:13039', origin: 'https://mirror-a.example.test' },
  b: { base: 'http://127.0.0.1:13040', origin: 'https://mirror-b.example.test' }
};
async function request(which, path, options = {}) {
  const { base, origin } = endpoints[which];
  return fetch(base + path, { ...options, headers: { origin, 'user-agent': 'Mirror-local-fixture', ...options.headers }, signal: AbortSignal.timeout(15000) });
}
async function login(which, email) {
  const response = await request(which, '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'Mirror-fixture-password!' }) });
  assert.equal(response.status, 200, `login ${which}`);
  const cookies = response.headers.getSetCookie();
  const session = cookies.find(cookie => cookie.startsWith('__Host-video_session='));
  const csrf = cookies.find(cookie => cookie.startsWith('__Host-video_csrf='));
  assert.match(session, /HttpOnly/i); assert.match(session, /Secure/i); assert.match(session, /SameSite=strict/i); assert.match(session, /Path=\//i); assert.doesNotMatch(session, /Domain=/i);
  return { cookie: cookies.map(cookie => cookie.split(';')[0]).join('; '), 'x-csrf-token': csrf.split(';')[0].slice('__Host-video_csrf='.length) };
}
const snapshot = () => JSON.parse(docker('exec', apiA, 'node', '-e', `${databaseGuard}const {PrismaClient}=require('@prisma/client');const p=new PrismaClient();(async()=>console.log(JSON.stringify({users:await p.user.count(),migrations:await p.$queryRawUnsafe('SELECT migration_name,checksum,finished_at FROM "_prisma_migrations" ORDER BY migration_name')})))().finally(()=>p.$disconnect());`));
async function healthy(which) {
  for (const path of ['/api/health', '/backend/health/ready']) assert.equal((await request(which, path)).status, 200, `${which} ${path}`);
}
(async () => {
  await Promise.all([healthy('a'), healthy('b')]);
  for (const [admin, api] of [[adminA, apiA], [adminB, apiB]]) {
    const answers = JSON.parse(docker('exec', admin, 'node', '-e', `require('dns').lookup('mirror-api-internal',{all:true},(e,a)=>{if(e)process.exitCode=1;else console.log(JSON.stringify(a.map(v=>v.address)))})`));
    const networks = JSON.parse(docker('inspect', api, '--format', '{{json .NetworkSettings.Networks}}'));
    const own = Object.values(networks).filter(n => n.Aliases?.includes('mirror-api-internal')).map(n => n.IPAddress);
    assert.equal(own.length, 1); assert.deepEqual(answers, own);
  }
  const oldA = await login('a', seed.staff);
  const staffB = await login('b', seed.staff);
  assert.equal((await request('a', '/backend/videos', { headers: oldA })).status, 401, 'Existing single-session revocation is preserved');
  const adminHeaders = await login('a', seed.admin);
  assert.equal((await request('b', '/backend/users', { headers: staffB })).status, 403, 'STAFF must not manage users');
  const before = snapshot();
  const path = `/backend/videos/${seed.videoId}`;
  const updated = await request('b', path, { method: 'PATCH', headers: { ...staffB, 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Updated through mirror B' }) });
  assert.equal(updated.status, 200);
  const read = await request('a', path, { headers: adminHeaders });
  assert.equal((await read.json()).video.title, 'Updated through mirror B');
  const denied = await request('b', path, { method: 'PATCH', headers: { cookie: staffB.cookie, 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Must not apply' }) });
  assert.equal(denied.status, 403, 'Missing CSRF must fail');
  const cors = await request('b', path, { headers: { ...staffB, origin: 'https://evil.example.test' } });
  assert.notEqual(cors.headers.get('access-control-allow-origin'), 'https://evil.example.test');
  assert.ok(cors.status >= 400, 'Untrusted origin must be rejected');
  docker('stop', adminB, apiB);
  try {
    await healthy('a');
    assert.equal((await request('a', path, { headers: adminHeaders })).status, 200);
  } finally { docker('start', apiB, adminB); }
  let ready = false;
  for (let attempt = 0; attempt < 30; attempt++) {
    try { await healthy('b'); ready = true; break; } catch { await new Promise(resolve => setTimeout(resolve, 1000)); }
  }
  assert.ok(ready, 'Mirror B must recover after restart');
  assert.deepEqual(snapshot(), before, 'Restart must not bootstrap users or execute migrations');
  assert.equal((await request('b', path, { headers: staffB })).status, 200, 'Session persists across restart');
  // Recreate only the named local fixture using fixture-only overrides.
  // The guard above has checked every running container's database identity.
  docker('compose', '-p', '3x-mirror-runtime-b', '--env-file', join(fixtureDirectory, 'b.env'),
    '-f', resolve(__dirname, '../docker-compose.mirror.yml'), '-f', join(fixtureDirectory, 'b.yml'),
    'up', '-d', '--no-build', '--force-recreate', '--wait', '--wait-timeout', '120');
  await Promise.all([healthy('a'), healthy('b')]);
  assert.deepEqual(snapshot(), before, 'Recreation must not bootstrap users or execute migrations');
  assert.equal((await request('b', path, { headers: staffB })).status, 200, 'Session persists across recreation');
  console.log('PASS: two Docker app pairs; private DNS; HTTP login/cookies/roles; shared metadata; CSRF/CORS; unavailable mirror isolation; restart/recreation/session recovery; unchanged users/migration history');
})().catch(error => { console.error(error.message); process.exitCode = 1; });
