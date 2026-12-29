import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appTarget } from '../../public/toapp.js';

const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };
const loc = (hostname, hash, search = '') => ({ hostname, hash, search });

test('Avansert på status.hofstad.net går til app.hofstad.net/status/ med samme fane', () => {
  assert.equal(appTarget(loc('status.hofstad.net', '#/avansert/jobber'), mem()), 'https://app.hofstad.net/status/#/avansert/jobber');
  assert.equal(appTarget(loc('status.hofstad.net', '#/avansert/malinger?m=a&r=7d'), mem()), 'https://app.hofstad.net/status/#/avansert/malinger?m=a&r=7d');
});

test('den åpne oversikten, app og lokalt blir der de er (ingen ring)', () => {
  assert.equal(appTarget(loc('status.hofstad.net', ''), mem()), null);
  assert.equal(appTarget(loc('status.hofstad.net', '#/'), mem()), null);
  assert.equal(appTarget(loc('app.hofstad.net', '#/avansert'), mem()), null);
  assert.equal(appTarget(loc('localhost', '#/avansert'), mem()), null);
});

test('?her holder Avansert på status.hofstad.net resten av fanen, og ingen tilgang vises her', () => {
  const s = mem();
  assert.equal(appTarget(loc('status.hofstad.net', '#/avansert', '?her'), s), null);
  assert.equal(appTarget(loc('status.hofstad.net', '#/avansert/logg'), s), null, 'huskes i fanen');
  assert.equal(appTarget(loc('status.hofstad.net', '#/avansert', '?ingen-tilgang'), mem()), null);
  // Uten lagring (privat modus) virker ?her likevel for den siden
  const broken = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); } };
  assert.equal(appTarget(loc('status.hofstad.net', '#/avansert', '?her'), broken), null);
  assert.equal(appTarget(loc('status.hofstad.net', '#/avansert'), broken), 'https://app.hofstad.net/status/#/avansert');
});
