/** One move in the `gameHistory` shape the analysis page reads. */
export interface HistoryMove {
  move: string;
  sanMove: string;
  lanMove: string;
  userId: string;
  username: string;
  fen: string;
}

/** A finished game. Kept forever so review links work and games can be counted. */
export interface GameRecord {
  roomId: string;
  gameType: 'blitz' | 'rapid' | 'classic' | 'untimed';
  /** coarse result */
  result: 'checkmate' | 'draw' | 'resign' | 'timeout';
  /** detailed reason from @relay-chess/game */
  reason: string;
  winningColor: 'white' | 'black' | null;
  timeControl: { initialMs: number; incrementMs: number } | null;
  whiteTeam: { id: string; name: string }[];
  blackTeam: { id: string; name: string }[];
  whiteTeamUserIds: string[];
  blackTeamUserIds: string[];
  userIds: string[];
  gameHistory: HistoryMove[];
  timestamp: Date;
  analysis?: unknown;
}

export type Period = 'daily' | 'weekly';

/** A player's score for one day or one week. Expires on its own. */
export interface Score {
  period: Period;
  /** bucket key, e.g. "2026-10-02" or "2026-W40" */
  key: string;
  userId: string;
  name: string;
  wins: number;
  losses: number;
  draws: number;
  /** when the database may delete it */
  expiresAt: Date;
}

export interface ContactMessage {
  name: string;
  email: string;
  message: string;
  userId?: string;
  sentAt: Date;
}

/** A supporter membership (Stripe subscription), keyed by the account's player id. */
export interface Supporter {
  playerId: string;
  customerId: string;
  subscriptionId: string;
  plan: 'monthly' | 'yearly' | null;
  /** Stripe's subscription status */
  status: string;
  /** perks show until this time */
  until: Date;
  cancelAtPeriodEnd: boolean;
  /** on the public supporters list (opt-in) */
  showOnWall: boolean;
  since: Date;
}

/**
 * One player's activity on one UTC day; one document per player per day.
 * Daily active users = documents for a day; how often someone plays = their
 * documents over a range.
 */
export interface Activity {
  playerId: string;
  /** UTC day, e.g. "2026-10-02" */
  day: string;
  /** false once they were signed in at any point that day */
  guest: boolean;
  /** games finished that day */
  games: number;
  firstSeen: Date;
  lastSeen: Date;
}

/** How many players were around on one UTC day. */
export interface DailyActive {
  day: string;
  /** everyone who opened the site or app */
  players: number;
  /** of those, signed in */
  signedIn: number;
  /** of those, finished at least one game */
  played: number;
}

/**
 * A banner document, as you'd write it in the `announcements` collection:
 *   { text: "We're live on Product Hunt", link: "https://...", linkText: "Upvote us",
 *     tone: "info", active: true, startsAt: ISODate(...), endsAt: ISODate(...), order: 0 }
 * Only text and active are required. Live = active and inside startsAt/endsAt (when set).
 */
export interface AnnouncementDoc {
  text: string;
  link?: string;
  linkText?: string;
  tone?: 'info' | 'warning';
  active: boolean;
  startsAt?: Date | null;
  endsAt?: Date | null;
  /** lower shows first */
  order?: number;
}

export interface Store {
  readonly kind: 'memory' | 'mongo';
  /** The Mongo database, when there is one. Accounts live in it too. */
  readonly db?: import('mongodb').Db;

  saveGame(game: GameRecord): Promise<void>;
  getGame(roomId: string): Promise<GameRecord | null>;
  setAnalysis(roomId: string, analysis: unknown): Promise<void>;
  /** How many finished games are stored. May be approximate; must be cheap. */
  countGames(): Promise<number>;

  /** Add one result to a player's score for a period, creating it if needed. */
  addScore(s: Omit<Score, 'wins' | 'losses' | 'draws'> & { outcome: 'win' | 'loss' | 'draw' }): Promise<void>;
  /** Move one player's scores onto another (a guest who turned out to be an account's player). */
  mergeScores(from: string, into: string, name: string): Promise<void>;
  /** Every score in one bucket; small enough to rank in memory. */
  listScores(period: Period, key: string): Promise<Score[]>;

  saveContact(msg: ContactMessage): Promise<void>;
  /** Supporter memberships, one per player. */
  getSupporter(playerId: string): Promise<Supporter | null>;
  /** Create or update; `since` is set on first save only. */
  saveSupporter(playerId: string, patch: Partial<Omit<Supporter, 'playerId' | 'since'>>): Promise<void>;
  listSupporters(): Promise<Supporter[]>;
  deleteSupporter(playerId: string): Promise<void>;
  /** Newest finished games any of these players were in. */
  gamesFor(userIds: string[], limit: number): Promise<GameRecord[]>;
  /** Note that a player was here on `day` (created on first sight), adding `games` finished games. */
  markActive(a: { playerId: string; day: string; guest: boolean; at: Date; games?: number }): Promise<void>;
  /** Everyone active on a day. */
  activeOn(day: string): Promise<Activity[]>;
  /** Head counts per day, for days `from` to `to` inclusive. Days with nobody are left out. */
  dailyActive(from: string, to: string): Promise<DailyActive[]>;
  /** Live banners right now, in order. */
  liveAnnouncements(now: Date): Promise<(AnnouncementDoc & { id: string })[]>;

  /**
   * Player ids of deleted accounts. Their games stay (for the totals), but
   * their tokens stop working and their profile is gone for good.
   */
  retirePlayers(ids: string[]): Promise<void>;
  retiredPlayers(): Promise<string[]>;
  /** Usernames of deleted accounts (lower case): nobody can take them again. */
  retireName(key: string): Promise<void>;
  retiredNames(): Promise<string[]>;
  /** Take these players off the leaderboards. */
  deleteScores(userIds: string[]): Promise<void>;
  close(): Promise<void>;
}
