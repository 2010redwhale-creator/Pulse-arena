
const sessionCookie = '__Host-pulse-session';
const sessionSeconds = 24 * 60 * 60;
const attemptWindowSeconds = 5 * 60;
const encoder = new TextEncoder();
const hex = bytes => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
const normalizeCode = value => value.toUpperCase().replace(/[\s-]/g, '');
let cachedAdmission;

function getAdmission(env) {
  const { ARENA_ACCESS_CODE: code, ARENA_SESSION_KEY: secret } = env;
  if (!code || !secret) return null;
  if (cachedAdmission?.code === code && cachedAdmission.secret === secret) {
    return cachedAdmission.ready;
  }
  const ready = crypto.subtle.importKey('raw', encoder.encode(secret), {name: 'HMAC', hash: 'SHA-256'}, false,
    ['sign', 'verify']).then(async key => {
    const expectedCode = await crypto.subtle.sign('HMAC', key, encoder.encode('code:' + normalizeCode(code)));
    return { key, expectedCode, sessionContext: 'session:' + hex(expectedCode) + ':' };
  });
  cachedAdmission = { code, secret, ready };
  return ready;
}

function cookieHeader(value, age) {
  return sessionCookie + '=' + value + '; Path=/; Max-Age=' + age + '; Secure; HttpOnly; SameSite=Lax';
}

async function admittedUser(request, admission) {
  const prefix = sessionCookie + '=';
  const token = request.headers.get('Cookie')?.split(';')
    .map(cookie => cookie.trim()).find(cookie => cookie.startsWith(prefix))?.slice(prefix.length);
  const match = /^([a-f0-9]{32})\.(\d{10,11})\.([a-f0-9]{64})$/.exec(token ?? '');
  if (!match) return null;
  const [, id, expires, signature] = match;
  if (Number(expires) <= Math.floor(Date.now() / 1000)) return null;
  const mac = Uint8Array.from(signature.match(/../g), pair => Number.parseInt(pair, 16));
  const verified = await crypto.subtle.verify('HMAC', admission.key, mac,
    encoder.encode(admission.sessionContext + id + '.' + expires));
  return verified ? { id, name: '파일럿 ' + id.slice(0, 5), owner: false } : null;
}

function sameOriginPost(request, url) {
  return request.method === 'POST' && request.headers.get('Origin') === url.origin &&
    request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() === 'application/json';
}

async function readLoginCode(request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const body = new Uint8Array(384);
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.byteLength > body.length) {
        await reader.cancel();
        return null;
      }
      body.set(value, length);
      length += value.byteLength;
    }
    const value = JSON.parse(new TextDecoder().decode(body.subarray(0, length)))?.code;
    return typeof value === 'string' && value.length <= 40 ? normalizeCode(value) : null;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

async function failedAdmission(request, env, admission) {
  const address = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  const hash = await crypto.subtle.sign('HMAC', admission.key, encoder.encode('attempt:' + address));
  const now = Math.floor(Date.now() / 1000);
  const window = Math.floor(now / attemptWindowSeconds);
  const result = await env.DB.prepare(`
    INSERT INTO arena_admission_attempts(client, window, attempts) VALUES(?, ?, 1)
    ON CONFLICT(client) DO UPDATE SET
      attempts = CASE WHEN window = excluded.window THEN min(attempts + 1, 9) ELSE 1 END,
      window = excluded.window
    RETURNING attempts
  `).bind(hex(hash), window).first();
  if (result?.attempts === 1) {
    await env.DB.prepare('DELETE FROM arena_admission_attempts WHERE window < ?').bind(window - 1).run();
  }
  if (result?.attempts >= 9) {
    return json({error: '입장 코드 입력이 여러 번 틀렸어요. 잠시 뒤 다시 시도해 주세요.'}, 429,
      {'Retry-After': String(attemptWindowSeconds - now % attemptWindowSeconds)});
  }
  return json({error: '입장 코드를 다시 확인해 주세요.'}, 401);
}

async function enterArena(request, env, admission) {
  const code = await readLoginCode(request);
  if (!code) return json({error: '입장 코드를 입력해 주세요.'}, 400);
  const valid = await crypto.subtle.verify('HMAC', admission.key, admission.expectedCode, encoder.encode('code:' + code));
  if (!valid) return failedAdmission(request, env, admission);

  const id = crypto.randomUUID().replaceAll('-', '');
  const expires = Math.floor(Date.now() / 1000) + sessionSeconds;
  const payload = id + '.' + expires;
  const signature = await crypto.subtle.sign('HMAC', admission.key, encoder.encode(admission.sessionContext + payload));
  return json({ ok: true }, 200, {'Set-Cookie': cookieHeader(payload + '.' + hex(signature), sessionSeconds)});
}
