import { Message, User } from '../types';

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init.body instanceof FormData ? {} : { 'content-type': 'application/json' }),
      ...(init.headers ?? {}),
    },
  });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(detail || `Request failed with ${response.status}`);
  }
  return response.json() as Promise<T>;
}

export function loginWithGoogle() {
  window.location.href = '/api/auth/google/start';
}

export async function logout() {
  await request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
}

export async function getMe() {
  return request<{ user: User }>('/api/me');
}

export async function listUsers(search = '') {
  const params = new URLSearchParams();
  if (search) params.set('search', search);
  return request<{ users: User[] }>(`/api/users${params.toString() ? `?${params}` : ''}`);
}

export async function getUser(uid: string) {
  return request<{ user: User }>(`/api/users/${encodeURIComponent(uid)}`);
}

export async function listFriends() {
  return request<{ friends: User[] }>('/api/friends');
}

export async function addFriend(uid: string) {
  return request<{ ok: boolean }>(`/api/friends/${encodeURIComponent(uid)}`, { method: 'POST' });
}

export async function listMessages(chatId: string) {
  return request<{ messages: Message[] }>(`/api/chats/${encodeURIComponent(chatId)}/messages`);
}

export async function sendMessage(chatId: string, receiverId: string, text: string) {
  return request<{ message: Message }>(`/api/chats/${encodeURIComponent(chatId)}/messages`, {
    method: 'POST',
    body: JSON.stringify({ receiverId, text }),
  });
}

export async function uploadImage(chatId: string, receiverId: string, file: File) {
  const form = new FormData();
  form.set('receiverId', receiverId);
  form.set('file', file);
  return request<{ message: Message }>(`/api/chats/${encodeURIComponent(chatId)}/attachments`, {
    method: 'POST',
    body: form,
  });
}

export function chatIdFor(a: string, b: string) {
  return [a, b].sort().join('_');
}
