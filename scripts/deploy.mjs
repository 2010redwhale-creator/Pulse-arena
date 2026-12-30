import {readFile,writeFile,rm,mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';

const {CLOUDFLARE_ACCOUNT_ID: account,CLOUDFLARE_API_TOKEN: token}=process.env;
if(!account || !token) throw Error('Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in GitHub Actions secrets.');
if (!/^[a-f0-9]{32}$/i.test(account.trim())) throw Error('CLOUDFLARE_ACCOUNT_ID must be 32 hexadecimal characters.');
const { ARENA_ACCESS_CODE, ARENA_SESSION_KEY } = process.env;
if (!ARENA_ACCESS_CODE || !/^[A-Za-z0-9]{8,40}$/.test(ARENA_ACCESS_CODE)) {
  throw Error('Set ARENA_ACCESS_CODE to 8–40 letters or digits in GitHub Actions secrets.');
}
if (!ARENA_SESSION_KEY || ARENA_SESSION_KEY.length < 32) {
  throw Error('Set ARENA_SESSION_KEY to a random value of at least 32 characters in GitHub Actions secrets.');
}
const config=JSON.parse(await readFile('wrangler.json','utf8'));
const db=config.d1_databases[0];
async function databases(query, body) {
  const url='https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(account.trim())+'/d1/database';
  const res=await fetch(url+query,{
    method:body?'POST':'GET',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify(body)
  });
  const data=await res.json();
  if(!res.ok || !data.success) throw Error('Cloudflare D1: '+JSON.stringify(data.errors));
  return data.result;
}
const name=db.database_name;
const existing=await databases('?name='+encodeURIComponent(name));
const database=existing.find(row=>row.name===name) ?? await databases('',{name,primary_location_hint:'apac'});
if(!database.uuid) throw Error('Missing D1 database ID');
db.database_id=database.uuid;
const path='wrangler.remote.json';
function run(...args) {
  execFileSync('wrangler',[...args,'--config',path],{stdio:'inherit'});
}
const tempDir = await mkdtemp(join(tmpdir(), 'pulse-arena-'));
const secretsPath = join(tempDir, 'secrets.json');
try {
  await writeFile(secretsPath, JSON.stringify({ ARENA_ACCESS_CODE, ARENA_SESSION_KEY }), { mode: 0o600 });
  await writeFile(path,JSON.stringify(config));
  run('d1','migrations','apply',db.binding,'--remote');
  run('deploy', '--secrets-file', secretsPath);
} finally {
  await Promise.all([rm(path, { force: true }), rm(tempDir, { recursive: true, force: true })]);
}
