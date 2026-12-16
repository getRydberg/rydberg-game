import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { request } from 'node:https';
import { GameDig } from 'gamedig';
import { idleSeconds, minecraftController } from './minecraft.js';

const env = process.env;
const kubeFile = name => readFileSync(new URL('file:///run/game-kube/' + name));
const kubeEndpoint = env.GAME_KUBE_URL || 'https://cluster-game:6443';
const workload = '/apis/apps/v1/namespaces/rydberg-game/statefulsets/minecraft';

function kube(path, patch) {
  const body = patch && JSON.stringify(patch);
  const headers = { Authorization: 'Bearer ' + kubeFile('token').toString().trim() };
  if (body) {
    headers['Content-Type'] = 'application/json-patch+json';
    headers['Content-Length'] = Buffer.byteLength(body);
  }

  return new Promise((resolve, reject) => {
    const req = request(new URL(path, kubeEndpoint), {
      ca: kubeFile('ca.crt'),
      method: body ? 'PATCH' : 'GET',
      headers,
      signal: AbortSignal.timeout(4000),
    }, response => {
      let data = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { data += chunk; });
      response.on('error', reject);
      response.on('end', () => {
        if (response.statusCode >= 300) {
          reject(new Error('k0s returned HTTP ' + response.statusCode));
          return;
        }
        try {
          resolve(JSON.parse(data));
        } catch (error) {
          reject(error);
        }
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

const controller = minecraftController({
  load: () => kube(workload),
  scale: (server, replicas) => kube(workload + '/scale', [
    { op: 'test', path: '/metadata/resourceVersion', value: server.metadata.resourceVersion },
    { op: 'replace', path: '/spec/replicas', value: replicas },
  ]),
  async query() {
    const result = await GameDig.query({
      type: 'protocol-minecraftvanilla',
      host: env.GAME_QUERY_HOST || 'cluster-game',
      port: Number(env.GAME_QUERY_PORT || 32565),
      givenPortOnly: true,
      maxRetries: 0,
      socketTimeout: 2500,
      attemptTimeout: 3500,
    });
    return { players: result.numplayers, capacity: result.maxplayers };
  },
});

const join = {
  address: env.GAME_JOIN_ADDRESS || 'minecraft.rydberg.app',
  publicReady: env.GAME_PUBLIC_JOIN_READY === 'true',
};
const hash = code => createHash('sha256').update(code).digest();
const webHost = env.GAME_WEB_HOST || 'game.rydberg.app';
const admin = env.GAME_ADMIN_PASSWORD && hash(env.GAME_ADMIN_PASSWORD);
const guest = env.GAME_GUEST_PASSWORD && hash(env.GAME_GUEST_PASSWORD);
const pack = 'integrated-boogaloo-1.3.4';
const rejected = new Map();
const loginWindow = 120_000;
setInterval(() => {
  for (const [client, attempts] of rejected) {
    if (attempts.until <= Date.now()) rejected.delete(client);
  }
}, loginWindow).unref();

const sessionKey = randomBytes(32);
const sessionSeconds = 43_200;
const sign = value => createHmac('sha256', sessionKey).update(value).digest('base64url');
const cookie = (value, maxAge) => '__Host-rydberg-game=' + value
  + '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=' + maxAge;

function sessionRole(headers) {
  const token = headers.cookie?.split(';').map(entry => entry.trim())
    .find(entry => entry.startsWith('__Host-rydberg-game='))?.split('=')[1];
  if (!token) return;
  const [role, expires, digest] = token.split('.');
  if (!['guest', 'admin'].includes(role) || !(Number(expires) > Date.now()) || !digest) return;
  if (timingSafeEqual(hash(sign(role + '.' + expires)), hash(digest))) return role;
}

const snapshot = canClose => ({ ...controller.status, idleSeconds, join, canClose });
const assets = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/assets/world.webp': ['assets/world.webp', 'image/webp'],
  '/assets/ark.webp': ['assets/ark.webp', 'image/webp'],
  '/assets/pixelify.woff2': ['assets/pixelify.woff2', 'font/woff2'],
  '/assets/favicon.png': ['assets/favicon.png', 'image/png'],
};

const server = createServer({ requestTimeout: 10000 }, async (req, res) => {
  if (req.headers['cf-visitor']?.includes('"http"')) {
    res.writeHead(308, { Location: 'https://' + webHost + (req.url.startsWith('/') ? req.url : '/') });
    return res.end();
  }

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  res.setHeader('Cache-Control', 'no-store');
  const path = req.url.split('?')[0];
  const json = (status, data) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(req.method === 'HEAD' ? undefined : JSON.stringify(data));
  };

  const login = (status = 200, error = '') => {
    const page = readFileSync(new URL('../frontend/login.html', import.meta.url), 'utf8');
    const feedback = error && '<p class="form-error" role="alert">' + error + '</p>';
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(req.method === 'HEAD' ? undefined : page.replace('<!-- login feedback -->', feedback));
  };
  const role = sessionRole(req.headers);
  const canClose = role === 'admin';
  const origin = req.headers.origin;
  const sameSite = req.headers['sec-fetch-site'] !== 'cross-site' && (!origin || origin === 'https://' + webHost);

  if (req.method === 'POST' && path === '/login') {
    if (!sameSite) return login(403, 'Open the command center and try again.');
    if (!admin || !guest || timingSafeEqual(admin, guest)) {
      return login(503, 'Set distinct passwords for the two access levels.');
    }
    const client = req.headers['cf-connecting-ip'] || req.socket.remoteAddress;
    const now = Date.now();
    const recent = rejected.get(client);
    const attempts = recent?.until > now ? recent : { until: now + loginWindow, count: 0 };
    if (attempts.count >= 12) {
      res.setHeader('Retry-After', Math.ceil((attempts.until - now) / 1000));
      return login(429, 'Too many attempts. Wait two minutes and try again.');
    }

    if (!req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) {
      return login(400, 'Submit the sign-in form to continue.');
    }
    let body = '';
    try {
      req.setEncoding('utf8');
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        body += chunk;
        if (body.length > 2048) {
          req.resume();
          return login(413, 'The sign-in details are too long.');
        }
      }
    } catch {
      return login(400, 'Could not read the sign-in details.');
    }

    const fields = new URLSearchParams(body);
    const identity = hash(fields.get('password') || '');
    const account = timingSafeEqual(admin, identity) ? 'admin' : timingSafeEqual(guest, identity) ? 'guest' : null;
    if (!account) {
      attempts.count += 1;
      if (rejected.size < 4096 || rejected.has(client)) rejected.set(client, attempts);
      return login(401, 'Check your username and password and try again.');
    }
    rejected.delete(client);
    const value = account + '.' + (now + sessionSeconds * 1000);
    res.writeHead(303, { Location: '/', 'Set-Cookie': cookie(value + '.' + sign(value), sessionSeconds) });
    return res.end();
  }

  if (req.method === 'POST' && path === '/logout') {
    if (!sameSite) return json(403, { error: 'Sign out from the command center.' });
    res.writeHead(303, { Location: '/', 'Set-Cookie': cookie('', 0) });
    return res.end();
  }

  if (!role && path === '/' && (req.method === 'GET' || req.method === 'HEAD')) return login();
  if (!role && (path.startsWith('/api/') || path === '/app.js')) return json(401, { error: 'Sign in to Rydberg Game.' });
  if ((req.method === 'GET' || req.method === 'HEAD') && path === '/api/minecraft') {
    return json(200, snapshot(canClose));
  }
  if (req.method === 'POST' && ['/api/minecraft/start', '/api/minecraft/stop'].includes(path)) {
    const action = path.split('/').at(-1);
    if (action === 'stop' && !canClose) return json(403, { error: 'Only an administrator can close Minecraft.' });
    if (!sameSite || req.headers['x-game-action'] !== action) return json(403, { error: 'Use the command center to control Minecraft.' });
    if (action === 'start' && req.headers['x-minecraft-pack'] !== pack) {
      return json(400, { error: 'That modpack is not available.' });
    }

    try {
      const status = await (action === 'start' ? controller.start() : controller.stop());
      if (action === 'start' && status.phase === 'stopping') {
        return json(409, { error: 'Minecraft is saving the world. Try again once it is offline.' });
      }
      return json(202, snapshot(canClose));
    } catch (error) {
      console.error('Minecraft ' + action + ':', error.message);
      return json(503, { error: 'Minecraft did not accept the request. Try again shortly.' });
    }
  }

  if ((req.method === 'GET' || req.method === 'HEAD') && Object.hasOwn(assets, path)) {
    const [file, type] = assets[path];
    try {
      const data = readFileSync(new URL('../frontend/' + file, import.meta.url));
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': data.length });
      return res.end(req.method === 'HEAD' ? undefined : data);
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('Reading asset:', error.message);
    }
  }
  json(404, { error: 'Page not found.' });
});

let pollTimer;
let shuttingDown = false;

async function poll() {
  await controller.refresh();
  if (!shuttingDown) pollTimer = setTimeout(poll, 10000);
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    shuttingDown = true;
    clearTimeout(pollTimer);
    server.close();
  });
}

server.listen(8080, '0.0.0.0', poll);
