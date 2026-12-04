import { toAccountSettings, toUsername, USERNAME, type AccountSettings } from '@relay-chess/game';
import { betterAuth } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { mongodbAdapter } from 'better-auth/adapters/mongodb';
import { fromNodeHeaders } from 'better-auth/node';
import { bearer, emailOTP } from 'better-auth/plugins';
import type { Db } from 'mongodb';
import { newGuest, type Identity } from './auth';
import type { Config } from './config';

/**
 * Optional accounts (Better Auth). Sign in with a code sent by email, no
 * passwords. An account keeps a player id and a reserved name; everything in
 * the game still runs on the player token from auth.ts, so signing in only
 * changes how you get that token.
 *
 * Clients send the Better Auth session token as a bearer token (no cookies:
 * the web app and this server are on different sites).
 */

/** Sends a sign-in code. Never awaited by Better Auth's route (timing). */
export type Mailer = (email: string, code: string) => Promise<void>;

export function resendMailer(config: Config): Mailer {
  return async (email, code) => {
    const link = `${config.WEB_URL}/signin?email=${encodeURIComponent(email)}&code=${code}`;
    if (!config.RESEND_API_KEY) {
      console.log(`[sign-in] code for ${email}: ${code}  (${link})`);
      return;
    }
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${config.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        from: config.EMAIL_FROM,
        to: email,
        subject: `${code} is your Relay Chess code`,
        text: `Your Relay Chess sign-in code is ${code}.\n\nOr tap to sign in: ${link}\n\nIt expires in 10 minutes. If you didn't ask for it, ignore this email.`,
        html: `<p style="font:16px system-ui,sans-serif">Your Relay Chess sign-in code is</p><p style="font:700 32px ui-monospace,monospace;letter-spacing:6px">${code}</p><p style="font:16px system-ui,sans-serif"><a href="${link}">Or tap here to sign in</a></p><p style="font:13px system-ui,sans-serif;color:#666">It expires in 10 minutes. If you didn't ask for it, ignore this email.</p>`,
      }),
    });
    if (!res.ok) console.error(`[sign-in] email to ${email} failed: ${res.status} ${await res.text()}`);
  };
}

const MODELS = { user: 'auth_users', session: 'auth_sessions', account: 'auth_accounts', verification: 'auth_verifications' };

/**
 * `nameRetired`: lower-case usernames of deleted accounts, which stay taken for good.
 * `onLinked`: a guest id was just linked to an account (signing in on another device).
 */
export function createAccounts(
  config: Config,
  db: Db | undefined,
  mail: Mailer,
  nameRetired: (key: string) => boolean = () => false,
  onLinked: (guestId: string, playerId: string, name: string) => Promise<void> = async () => {},
) {
  const auth = betterAuth({
    secret: config.AUTH_SECRET,
    baseURL: config.SERVER_URL ?? `http://localhost:${config.PORT}`,
    basePath: '/api/auth',
    trustedOrigins: config.CORS_ORIGINS,
    database: db
      ? mongodbAdapter(db)
      : memoryAdapter(Object.fromEntries(Object.values(MODELS).map((m) => [m, []]))),
    user: {
      modelName: MODELS.user,
      additionalFields: {
        /** the player id used in games, leaderboards and records */
        playerId: { type: 'string', required: false, input: false },
        username: { type: 'string', required: false, input: false },
        /** lower case, for uniqueness */
        usernameKey: { type: 'string', required: false, input: false },
        /** guest ids from other devices: their past games count as yours */
        linkedPlayerIds: { type: 'string[]', required: false, input: false },
        /** set once the player has chosen their username after signing up */
        namePicked: { type: 'boolean', required: false, input: false },
        /** settings that follow the account across devices (AccountSettings) */
        settings: { type: 'json', required: false, input: false },
      },
    },
    session: { modelName: MODELS.session, expiresIn: 60 * 60 * 24 * 90 },
    account: { modelName: MODELS.account },
    verification: { modelName: MODELS.verification },
    // Rate limits are per client IP. Render appends to X-Forwarded-For (several
    // addresses, which Better Auth won't trust), so read the single address its
    // Cloudflare edge sets. Without the header (local dev) all clients share one bucket.
    advanced: { ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] } },
    plugins: [
      bearer(),
      emailOTP({
        expiresIn: 600,
        allowedAttempts: 5,
        storeOTP: 'hashed',
        sendVerificationOTP: async ({ email, otp }) => {
          void mail(email, otp).catch((e) => console.error('[sign-in] mailer error', e));
        },
      }),
    ],
  });

  type AccountUser = {
    id: string;
    email: string;
    playerId?: string | null;
    username?: string | null;
    linkedPlayerIds?: string[] | null;
    namePicked?: boolean | null;
    settings?: unknown;
  };
  const ctx = () => auth.$context;

  async function findByName(name: string): Promise<AccountUser | null> {
    const { adapter } = await ctx();
    return adapter.findOne<AccountUser>({ model: 'user', where: [{ field: 'usernameKey', value: name.toLowerCase() }] });
  }

  async function findByPlayer(playerId: string): Promise<AccountUser | null> {
    const { adapter } = await ctx();
    return adapter.findOne<AccountUser>({ model: 'user', where: [{ field: 'playerId', value: playerId }] });
  }

  /**
   * Accounts that own any of these player ids, as their main player or a
   * guest they linked by signing in on another device. "contains" works on
   * array fields in both the Mongo and memory adapters; it can match a
   * substring in Mongo, so membership is checked again here.
   */
  async function ownersOf(playerIds: string[]): Promise<Map<string, AccountUser>> {
    const out = new Map<string, AccountUser>();
    if (!playerIds.length) return out;
    const { adapter } = await ctx();
    const users = await adapter.findMany<AccountUser>({
      model: 'user',
      where: [
        { field: 'playerId', operator: 'in', value: playerIds, connector: 'OR' },
        ...playerIds.map((id) => ({ field: 'linkedPlayerIds', operator: 'contains' as const, value: id, connector: 'OR' as const })),
      ],
    });
    for (const u of users) {
      for (const id of [u.playerId, ...(u.linkedPlayerIds ?? [])]) if (id && playerIds.includes(id)) out.set(id, u);
    }
    return out;
  }

  async function update(userId: string, data: Partial<Omit<AccountUser, 'id'>> & { usernameKey?: string }) {
    const { internalAdapter } = await ctx();
    await internalAdapter.updateUser(userId, data);
  }

  /** A free name based on `base`: "Quiet Rook", else "Quiet Rook 2", "Quiet Rook 3"… */
  /** Held by an account, or by one that was deleted. */
  const held = async (name: string) => nameRetired(name.toLowerCase()) || !!(await findByName(name));

  async function freeName(raw: string): Promise<string> {
    const base = toUsername(raw);
    if (!(await held(base))) return base;
    for (let n = 2; n < 1000; n++) {
      const name = `${base.slice(0, 20 - String(n).length)}${n}`;
      if (!(await held(name))) return name;
    }
    return (toUsername(newGuest().name).slice(0, 16) + Date.now().toString(36).slice(-4));
  }

  return {
    auth,

    /** The signed-in account for these request headers, or null. */
    async sessionUser(headers: Record<string, string | string[] | undefined>): Promise<AccountUser | null> {
      const s = await auth.api.getSession({ headers: fromNodeHeaders(headers) });
      return (s?.user as AccountUser | undefined) ?? null;
    },

    /**
     * The player behind an account. The first time, the guest you were
     * playing as becomes the account's player, so you keep your id, name and
     * scores (the name gets a number if an account already has it).
     */
    async playerFor(user: AccountUser, guest: Identity | null): Promise<Identity> {
      if (user.playerId && user.username) {
        // Signing in on another device: that guest's games become yours too.
        const linked = user.linkedPlayerIds ?? [];
        if (guest?.guest && guest.id !== user.playerId && !linked.includes(guest.id) && !(await findByPlayer(guest.id))) {
          await update(user.id, { linkedPlayerIds: [...linked, guest.id].slice(-20) });
          await onLinked(guest.id, user.playerId, user.username);
        }
        return { id: user.playerId, name: user.username, guest: false };
      }
      const base = guest?.guest ? guest : newGuest();
      // a guest token whose id already belongs to an account can't be claimed twice
      const id = guest?.guest && !(await findByPlayer(base.id)) ? base.id : newGuest().id;
      const name = await freeName(base.name);
      await update(user.id, { playerId: id, username: name, usernameKey: name.toLowerCase() });
      return { id, name, guest: false };
    },

    /** Is this name held by an account other than this player's? */
    async nameTaken(name: string, playerId: string): Promise<boolean> {
      if (nameRetired(name.toLowerCase())) return true;
      const owner = await findByName(name);
      return !!owner && owner.playerId !== playerId;
    },

    /** Every player id whose games belong to this player (theirs plus linked guests). */
    async playerIds(playerId: string): Promise<{ ids: string[]; account: AccountUser | null }> {
      const account = (await ownersOf([playerId])).get(playerId) ?? null;
      if (!account?.playerId) return { ids: [playerId], account: null };
      return { ids: [account.playerId, ...(account.linkedPlayerIds ?? [])], account };
    },

    /** Public account info (check mark, tagline, link) for these players. */
    async publicInfo(playerIds: string[]): Promise<Map<string, { username?: string }>> {
      const out = new Map<string, { username?: string }>();
      for (const [id, u] of await ownersOf(playerIds)) {
        out.set(id, u.username ? { username: u.username } : {});
      }
      return out;
    },

    /** Has this account chosen a valid username yet? New accounts, and older ones with spaces in their name, must. */
    needsName: (user: AccountUser) => !user.namePicked || !USERNAME.test(user.username ?? ''),

    /** The account's saved settings. */
    settings: (user: AccountUser): AccountSettings => toAccountSettings(user.settings),

    /** Merge a change into the account's settings; returns all of them. */
    async saveSettings(user: AccountUser, patch: AccountSettings): Promise<AccountSettings> {
      const settings = { ...toAccountSettings(user.settings), ...patch };
      await update(user.id, { settings });
      return settings;
    },

    /** Delete an account: its sessions, sign-in methods and the user (which frees the name). */
    async remove(user: AccountUser) {
      const { internalAdapter } = await ctx();
      await internalAdapter.deleteUserSessions(user.id);
      await internalAdapter.deleteAccounts(user.id);
      await internalAdapter.deleteUser(user.id);
    },

    /** Keep an account's reserved name in step with a rename. */
    async rename(playerId: string, name: string) {
      const owner = await findByPlayer(playerId);
      if (owner) await update(owner.id, { username: name, usernameKey: name.toLowerCase(), namePicked: true });
    },
  };
}

export type Accounts = ReturnType<typeof createAccounts>;
