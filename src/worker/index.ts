import {
  SESSION_COOKIE,
  clearCookie,
  makeOAuthStateCookie,
  parseCookies,
  randomToken,
  readOAuthState,
  serializeCookie,
  sha256Hex,
} from './auth';

type Env = {
  DB: D1Database;
  ATTACHMENTS: R2Bucket;
  REALTIME_HUB: DurableObjectNamespace;
  ASSETS: Fetcher;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  SESSION_SECRET: string;
  APP_URL?: string;
};

type UserRow = {
  uid: string;
  display_name: string;
  email: string;
  photo_url: string | null;
  status: string;
  last_seen: string;
};

type SessionUser = {
  uid: string;
  displayName: string;
  email: string;
  photoURL: string;
  status: string;
  lastSeen: string;
};

type SocketMeta = {
  userId: string;
  chats: Set<string>;
};

const jsonHeaders = {
  'content-type': 'application/json; charset=utf-8',
  'x-content-type-options': 'nosniff',
};

function json(data: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(data), {
    ...init,
    headers: { ...jsonHeaders, ...(init.headers ?? {}) },
  });
}

function requireConfig(env: Env) {
  const missing = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'SESSION_SECRET'].filter((key) => !env[key as keyof Env]);
  if (missing.length) {
    throw new Response(`Missing Cloudflare secret(s): ${missing.join(', ')}`, { status: 500 });
  }
}

function appUrl(request: Request, env: Env) {
  return env.APP_URL || new URL(request.url).origin;
}

function toUser(row: UserRow): SessionUser {
  return {
    uid: row.uid,
    displayName: row.display_name,
    email: row.email,
    photoURL: row.photo_url ?? '',
    status: row.status,
    lastSeen: row.last_seen,
  };
}

function canonicalChatId(a: string, b: string) {
  return [a, b].sort().join('_');
}

function chatParticipants(chatId: string) {
  const parts = chatId.split('_');
  return parts.length === 2 ? parts : null;
}

function userCanAccessChat(userId: string, chatId: string) {
  const parts = chatParticipants(chatId);
  return !!parts && parts.includes(userId);
}

async function getSessionUser(request: Request, env: Env): Promise<SessionUser | null> {
  const sessionToken = parseCookies(request.headers.get('cookie'))[SESSION_COOKIE];
  if (!sessionToken) return null;
  const sessionId = await sha256Hex(sessionToken);
  const row = await env.DB.prepare(
    `SELECT users.uid, users.display_name, users.email, users.photo_url, users.status, users.last_seen
     FROM sessions
     JOIN users ON users.uid = sessions.user_uid
     WHERE sessions.id = ? AND sessions.expires_at > datetime('now')`,
  )
    .bind(sessionId)
    .first<UserRow>();
  return row ? toUser(row) : null;
}

async function requireUser(request: Request, env: Env) {
  const user = await getSessionUser(request, env);
  if (!user) throw json({ error: 'Unauthorized' }, { status: 401 });
  return user;
}

async function broadcast(env: Env, event: Record<string, unknown>) {
  const id = env.REALTIME_HUB.idFromName('messenger');
  await env.REALTIME_HUB.get(id).fetch('https://realtime.local/broadcast', {
    method: 'POST',
    body: JSON.stringify(event),
  });
}

async function handleGoogleStart(request: Request, env: Env) {
  requireConfig(env);
  const { state, cookie } = await makeOAuthStateCookie(env.SESSION_SECRET);
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', env.GOOGLE_CLIENT_ID);
  url.searchParams.set('redirect_uri', `${appUrl(request, env)}/api/auth/google/callback`);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'openid email profile');
  url.searchParams.set('state', state);
  url.searchParams.set('prompt', 'select_account');
  return new Response(null, {
    status: 302,
    headers: {
      location: url.toString(),
      'set-cookie': cookie,
    },
  });
}

async function handleGoogleCallback(request: Request, env: Env) {
  requireConfig(env);
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const returnedState = url.searchParams.get('state');
  const expectedState = await readOAuthState(parseCookies(request.headers.get('cookie')), env.SESSION_SECRET);
  if (!code || !returnedState || !expectedState || returnedState !== expectedState) {
    return new Response('Invalid OAuth state', { status: 400 });
  }

  const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      code,
      grant_type: 'authorization_code',
      redirect_uri: `${appUrl(request, env)}/api/auth/google/callback`,
    }),
  });
  if (!tokenResponse.ok) return new Response('Google token exchange failed', { status: 502 });
  const tokenData = (await tokenResponse.json()) as { access_token: string };

  const profileResponse = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { authorization: `Bearer ${tokenData.access_token}` },
  });
  if (!profileResponse.ok) return new Response('Google profile fetch failed', { status: 502 });
  const profile = (await profileResponse.json()) as {
    sub: string;
    name?: string;
    email?: string;
    picture?: string;
  };
  if (!profile.sub || !profile.email) return new Response('Google profile missing required fields', { status: 502 });

  const uid = `google:${profile.sub}`;
  await env.DB.prepare(
    `INSERT INTO users (uid, google_sub, display_name, email, photo_url, status, last_seen)
     VALUES (?, ?, ?, ?, ?, 'online', datetime('now'))
     ON CONFLICT(uid) DO UPDATE SET
       display_name = excluded.display_name,
       email = excluded.email,
       photo_url = excluded.photo_url,
       status = 'online',
       last_seen = datetime('now')`,
  )
    .bind(uid, profile.sub, profile.name || profile.email, profile.email, profile.picture || null)
    .run();

  const token = randomToken();
  const sessionId = await sha256Hex(token);
  await env.DB.prepare(
    `INSERT INTO sessions (id, user_uid, expires_at)
     VALUES (?, ?, datetime('now', '+30 days'))`,
  )
    .bind(sessionId, uid)
    .run();

  const headers = new Headers({ location: '/' });
  headers.append('set-cookie', serializeCookie(SESSION_COOKIE, token, { maxAge: 60 * 60 * 24 * 30 }));
  headers.append('set-cookie', clearCookie('messenger_oauth_state'));
  return new Response(null, {
    status: 302,
    headers,
  });
}

async function handleLogout(request: Request, env: Env) {
  const token = parseCookies(request.headers.get('cookie'))[SESSION_COOKIE];
  const user = await getSessionUser(request, env);
  if (token) {
    await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(await sha256Hex(token)).run();
  }
  if (user) {
    await env.DB.prepare("UPDATE users SET status = 'offline', last_seen = datetime('now') WHERE uid = ?").bind(user.uid).run();
    await broadcast(env, { type: 'presence', userId: user.uid, status: 'offline' });
  }
  return json({ ok: true }, { headers: { 'set-cookie': clearCookie(SESSION_COOKIE) } });
}

async function listUsers(request: Request, env: Env, user: SessionUser) {
  const search = new URL(request.url).searchParams.get('search')?.trim().toLowerCase();
  const pattern = `%${search ?? ''}%`;
  const result = await env.DB.prepare(
    `SELECT uid, display_name, email, photo_url, status, last_seen
     FROM users
     WHERE uid != ? AND (? = '' OR lower(display_name) LIKE ? OR lower(email) LIKE ?)
     ORDER BY display_name COLLATE NOCASE
     LIMIT 100`,
  )
    .bind(user.uid, search ?? '', pattern, pattern)
    .all<UserRow>();
  return json({ users: result.results.map(toUser) });
}

async function getUser(env: Env, uid: string) {
  const row = await env.DB.prepare(
    'SELECT uid, display_name, email, photo_url, status, last_seen FROM users WHERE uid = ?',
  )
    .bind(uid)
    .first<UserRow>();
  return row ? json({ user: toUser(row) }) : json({ error: 'Not found' }, { status: 404 });
}

async function listFriends(env: Env, user: SessionUser) {
  const result = await env.DB.prepare(
    `SELECT users.uid, users.display_name, users.email, users.photo_url, users.status, users.last_seen
     FROM friends
     JOIN users ON users.uid = friends.friend_uid
     WHERE friends.user_uid = ?
     ORDER BY users.display_name COLLATE NOCASE`,
  )
    .bind(user.uid)
    .all<UserRow>();
  return json({ friends: result.results.map(toUser) });
}

async function addFriend(env: Env, user: SessionUser, friendUid: string) {
  if (friendUid === user.uid) return json({ error: 'Cannot add yourself' }, { status: 400 });
  const exists = await env.DB.prepare('SELECT uid FROM users WHERE uid = ?').bind(friendUid).first<{ uid: string }>();
  if (!exists) return json({ error: 'User not found' }, { status: 404 });
  await env.DB.prepare('INSERT OR IGNORE INTO friends (user_uid, friend_uid) VALUES (?, ?)').bind(user.uid, friendUid).run();
  await env.DB.prepare('INSERT OR IGNORE INTO friends (user_uid, friend_uid) VALUES (?, ?)').bind(friendUid, user.uid).run();
  return json({ ok: true });
}

async function listMessages(env: Env, user: SessionUser, chatId: string) {
  if (!userCanAccessChat(user.uid, chatId)) return json({ error: 'Forbidden' }, { status: 403 });
  const result = await env.DB.prepare(
    `SELECT id, chat_id, sender_id, receiver_id, text, image_key, image_content_type, created_at
     FROM messages
     WHERE chat_id = ?
     ORDER BY created_at ASC
     LIMIT 200`,
  )
    .bind(chatId)
    .all();
  return json({
    messages: result.results.map((row: any) => ({
      id: row.id,
      chatId: row.chat_id,
      senderId: row.sender_id,
      receiverId: row.receiver_id,
      text: row.text,
      imageUrl: row.image_key ? `/api/attachments/${encodeURIComponent(row.image_key)}` : undefined,
      timestamp: row.created_at,
    })),
  });
}

async function createMessage(request: Request, env: Env, user: SessionUser, chatId: string) {
  if (!userCanAccessChat(user.uid, chatId)) return json({ error: 'Forbidden' }, { status: 403 });
  const body = (await request.json()) as { text?: string; receiverId?: string };
  const text = (body.text ?? '').trim();
  const parts = chatParticipants(chatId);
  const receiverId = body.receiverId || parts?.find((id) => id !== user.uid);
  if (!text || !receiverId || canonicalChatId(user.uid, receiverId) !== chatId) {
    return json({ error: 'Invalid message' }, { status: 400 });
  }
  const id = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO messages (id, chat_id, sender_id, receiver_id, text)
     VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(id, chatId, user.uid, receiverId, text)
    .run();
  const message = {
    id,
    chatId,
    senderId: user.uid,
    receiverId,
    text,
    timestamp: new Date().toISOString(),
  };
  await broadcast(env, { type: 'message:new', chatId, targetUserIds: parts, message });
  return json({ message }, { status: 201 });
}

async function uploadAttachment(request: Request, env: Env, user: SessionUser, chatId: string) {
  if (!userCanAccessChat(user.uid, chatId)) return json({ error: 'Forbidden' }, { status: 403 });
  const form = await request.formData();
  const file = form.get('file');
  const receiverId = String(form.get('receiverId') ?? '');
  if (!(file instanceof File) || !receiverId || canonicalChatId(user.uid, receiverId) !== chatId) {
    return json({ error: 'Invalid upload' }, { status: 400 });
  }
  if (!file.type.startsWith('image/')) return json({ error: 'Only image uploads are allowed' }, { status: 415 });
  if (file.size > 5 * 1024 * 1024) return json({ error: 'Image must be smaller than 5MB' }, { status: 413 });
  const key = `${chatId}/${crypto.randomUUID()}`;
  await env.ATTACHMENTS.put(key, file.stream(), {
    httpMetadata: { contentType: file.type },
    customMetadata: { chatId, uploader: user.uid },
  });
  const id = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO messages (id, chat_id, sender_id, receiver_id, text, image_key, image_content_type)
     VALUES (?, ?, ?, ?, '', ?, ?)`,
  )
    .bind(id, chatId, user.uid, receiverId, key, file.type)
    .run();
  const message = {
    id,
    chatId,
    senderId: user.uid,
    receiverId,
    text: '',
    imageUrl: `/api/attachments/${encodeURIComponent(key)}`,
    timestamp: new Date().toISOString(),
  };
  await broadcast(env, { type: 'message:new', chatId, targetUserIds: chatParticipants(chatId), message });
  return json({ message }, { status: 201 });
}

async function getAttachment(env: Env, user: SessionUser, key: string) {
  const object = await env.ATTACHMENTS.get(key);
  if (!object) return new Response('Not found', { status: 404 });
  const chatId = object.customMetadata?.chatId || key.split('/')[0];
  if (!userCanAccessChat(user.uid, chatId)) return new Response('Forbidden', { status: 403 });
  return new Response(object.body, {
    headers: {
      'content-type': object.httpMetadata?.contentType || 'application/octet-stream',
      'cache-control': 'private, max-age=3600',
      'x-content-type-options': 'nosniff',
    },
  });
}

async function handleRealtime(request: Request, env: Env, user: SessionUser) {
  if (request.headers.get('upgrade') !== 'websocket') return new Response('Expected websocket', { status: 426 });
  await broadcast(env, { type: 'presence', userId: user.uid, status: 'online' });
  const id = env.REALTIME_HUB.idFromName('messenger');
  return env.REALTIME_HUB.get(id).fetch(request, {
    headers: {
      ...Object.fromEntries(request.headers),
      'x-user-id': user.uid,
    },
  });
}

async function route(request: Request, env: Env) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);

  if (url.pathname === '/api/auth/google/start' && request.method === 'GET') return handleGoogleStart(request, env);
  if (url.pathname === '/api/auth/google/callback' && request.method === 'GET') return handleGoogleCallback(request, env);
  if (url.pathname === '/api/auth/logout' && request.method === 'POST') return handleLogout(request, env);

  const user = await requireUser(request, env);
  await env.DB.prepare("UPDATE users SET status = 'online', last_seen = datetime('now') WHERE uid = ?").bind(user.uid).run();

  if (url.pathname === '/api/me' && request.method === 'GET') return json({ user });
  if (url.pathname === '/api/realtime' && request.method === 'GET') return handleRealtime(request, env, user);
  if (url.pathname === '/api/users' && request.method === 'GET') return listUsers(request, env, user);
  const userMatch = url.pathname.match(/^\/api\/users\/(.+)$/);
  if (userMatch && request.method === 'GET') return getUser(env, decodeURIComponent(userMatch[1]));
  if (url.pathname === '/api/friends' && request.method === 'GET') return listFriends(env, user);
  const friendMatch = url.pathname.match(/^\/api\/friends\/(.+)$/);
  if (friendMatch && request.method === 'POST') return addFriend(env, user, decodeURIComponent(friendMatch[1]));

  const messageMatch = url.pathname.match(/^\/api\/chats\/(.+)\/messages$/);
  if (messageMatch && request.method === 'GET') return listMessages(env, user, decodeURIComponent(messageMatch[1]));
  if (messageMatch && request.method === 'POST') return createMessage(request, env, user, decodeURIComponent(messageMatch[1]));
  const uploadMatch = url.pathname.match(/^\/api\/chats\/(.+)\/attachments$/);
  if (uploadMatch && request.method === 'POST') return uploadAttachment(request, env, user, decodeURIComponent(uploadMatch[1]));
  const attachmentMatch = url.pathname.match(/^\/api\/attachments\/(.+)$/);
  if (attachmentMatch && request.method === 'GET') return getAttachment(env, user, decodeURIComponent(attachmentMatch[1]));

  return json({ error: 'Not found' }, { status: 404 });
}

export class RealtimeHub implements DurableObject {
  private sockets = new Map<WebSocket, SocketMeta>();

  constructor(private state: DurableObjectState, private env: Env) {}

  async fetch(request: Request) {
    if (request.headers.get('upgrade') === 'websocket') {
      const userId = request.headers.get('x-user-id');
      if (!userId) return new Response('Unauthorized', { status: 401 });
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      server.accept();
      this.sockets.set(server, { userId, chats: new Set() });
      server.addEventListener('message', (event) => this.onMessage(server, event));
      server.addEventListener('close', () => this.sockets.delete(server));
      server.addEventListener('error', () => this.sockets.delete(server));
      return new Response(null, { status: 101, webSocket: client });
    }

    if (new URL(request.url).pathname === '/broadcast' && request.method === 'POST') {
      const event = await request.json<Record<string, unknown>>();
      this.broadcast(event);
      return new Response('ok');
    }

    return new Response('Not found', { status: 404 });
  }

  private onMessage(socket: WebSocket, event: MessageEvent) {
    const meta = this.sockets.get(socket);
    if (!meta || typeof event.data !== 'string') return;
    const data = safeJson(event.data);
    if (!data || typeof data.type !== 'string') return;

    if (data.type === 'subscribe' && typeof data.chatId === 'string' && userCanAccessChat(meta.userId, data.chatId)) {
      meta.chats.add(data.chatId);
      socket.send(JSON.stringify({ type: 'subscribed', chatId: data.chatId }));
      return;
    }

    if (['typing', 'call:offer', 'call:answer', 'call:candidate', 'call:hangup'].includes(data.type)) {
      const outgoing = { ...data, senderId: meta.userId };
      this.broadcast(outgoing);
    }
  }

  private broadcast(event: Record<string, unknown>) {
    const targetUserIds = Array.isArray(event.targetUserIds) ? new Set(event.targetUserIds) : null;
    const chatId = typeof event.chatId === 'string' ? event.chatId : null;
    for (const [socket, meta] of this.sockets) {
      const targetsUser = targetUserIds?.has(meta.userId) || event.targetUserId === meta.userId;
      const targetsChat = chatId ? meta.chats.has(chatId) : false;
      if (targetsUser || targetsChat) {
        socket.send(JSON.stringify(event));
      }
    }
  }
}

function safeJson(value: string): any | null {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

export default {
  async fetch(request: Request, env: Env) {
    try {
      return await route(request, env);
    } catch (error) {
      if (error instanceof Response) return error;
      console.error(error);
      return json({ error: 'Internal server error' }, { status: 500 });
    }
  },
};
