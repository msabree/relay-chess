import { useEffect, useState } from 'react';
import { toAccountSettings, type AccountSettings } from '@relay-chess/game';
import { ARENAS, BOARD_COLOR_SCHEMES, SERVER_URL } from '@/constants';
import { useIsSupporter } from '@/hooks/useSupport';
import { getSession, onAuthChange } from '@/lib/auth';

/**
 * Settings. Signed in, they live on your account and follow you across
 * devices; localStorage is the copy this device renders from, and all a guest
 * has. To add one: add it to accountSettingsSchema (packages/game), then
 * declare it below with setting().
 */
type Key = keyof AccountSettings;

const account = async (session: string, patch?: AccountSettings): Promise<AccountSettings> => {
  const res = await fetch(`${SERVER_URL}/account/settings`, {
    method: patch ? 'PATCH' : 'GET',
    headers: { authorization: `Bearer ${session}`, ...(patch ? { 'content-type': 'application/json' } : {}) },
    ...(patch ? { body: JSON.stringify(patch) } : {}),
  });
  if (!res.ok) throw new Error(`settings ${res.status}`);
  return toAccountSettings(((await res.json()) as { settings?: unknown }).settings);
};

const all: { name: Key; stored: () => string | null; apply: (value: string) => void }[] = [];

function setting(name: Key, key: string, fallback: string) {
  const listeners = new Set<(v: string) => void>();
  const stored = () => {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  };
  /** Keep on this device and re-render. */
  const apply = (value: string) => {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      /* ignore */
    }
    listeners.forEach((l) => l(value));
  };
  const set = (value: string) => {
    apply(value);
    const session = getSession();
    // best effort: the device keeps the choice either way
    if (session) void account(session, { [name]: value }).catch(() => {});
  };
  const use = () => {
    const [value, setValue] = useState(fallback);
    useEffect(() => {
      setValue(stored() ?? fallback);
      listeners.add(setValue);
      return () => void listeners.delete(setValue);
    }, []);
    return value;
  };
  all.push({ name, stored, apply });
  return { set, use };
}

const board = setting('board', 'relaychess.board', BOARD_COLOR_SCHEMES[0].value);
const arena = setting('arena', 'relaychess.arena', '');

export const setBoardColor = board.set;
export const setArena = arena.set;

/**
 * Bring this device in line with the account: what the account has wins, and
 * anything it doesn't have yet is saved from this device (so settings picked
 * before signing in, or before settings were saved to accounts, carry over).
 */
let syncing: Promise<void> | null = null;
function sync() {
  const session = getSession();
  if (!session || syncing) return;
  syncing = (async () => {
    const saved = await account(session);
    const missing: Record<string, string> = {};
    for (const s of all) {
      const value = saved[s.name];
      const local = s.stored();
      if (value !== undefined) {
        if (value !== local) s.apply(value);
      } else if (local !== null) missing[s.name] = local;
    }
    if (Object.keys(missing).length) await account(session, missing);
  })()
    .catch(() => {})
    .finally(() => (syncing = null));
}

if (typeof window !== 'undefined') {
  sync(); // page load
  onAuthChange(sync); // sign in
}

/**
 * The board color scheme you picked. Supporter colors fall back to the
 * default when a membership ends.
 */
export function useBoardColor() {
  const value = board.use();
  const supporter = useIsSupporter();
  const scheme = BOARD_COLOR_SCHEMES.find((s) => s.value === value);
  return scheme && (!scheme.supporter || supporter) ? scheme : BOARD_COLOR_SCHEMES[0];
}

/** The supporter arena you picked, or null (none, or not a supporter). */
export function useArena() {
  const value = arena.use();
  const supporter = useIsSupporter();
  return (supporter && ARENAS.find((a) => a.value === value)) || null;
}
