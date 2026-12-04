import type { Activity, AnnouncementDoc, ContactMessage, GameRecord, Score, Store, Supporter } from './types';

/** Everything in process memory. Default for local dev and tests. */
export function createMemoryStore(): Store & { contacts: ContactMessage[]; announcements: AnnouncementDoc[]; supporters: Map<string, Supporter> } {
  const games = new Map<string, GameRecord>();
  const scores = new Map<string, Score>();
  const contacts: ContactMessage[] = [];
  const retired = new Set<string>();
  const supporters = new Map<string, Supporter>();
  const retiredNames = new Set<string>();
  const activity = new Map<string, Activity>();
  /** none by default; tests (or a dev) can push some */
  const announcements: AnnouncementDoc[] = [];
  const copy = <T>(v: T): T => structuredClone(v);

  return {
    kind: 'memory',
    contacts,
    announcements,
    supporters,
    async saveGame(game) {
      if (!games.has(game.roomId)) games.set(game.roomId, copy(game));
    },
    async getGame(roomId) {
      const g = games.get(roomId);
      return g ? copy(g) : null;
    },
    async setAnalysis(roomId, analysis) {
      const g = games.get(roomId);
      if (g) g.analysis = copy(analysis);
    },
    async countGames() {
      return games.size;
    },
    async addScore({ outcome, ...s }) {
      const id = `${s.period}|${s.key}|${s.userId}`;
      const cur = scores.get(id) ?? { ...s, wins: 0, losses: 0, draws: 0 };
      cur.name = s.name;
      cur.expiresAt = s.expiresAt;
      if (outcome === 'win') cur.wins++;
      else if (outcome === 'loss') cur.losses++;
      else cur.draws++;
      scores.set(id, cur);
    },
    async mergeScores(from, into, name) {
      for (const [k, sc] of [...scores]) {
        if (sc.userId !== from) continue;
        const id = `${sc.period}|${sc.key}|${into}`;
        const cur = scores.get(id) ?? { ...sc, userId: into, wins: 0, losses: 0, draws: 0 };
        scores.set(id, { ...cur, name, wins: cur.wins + sc.wins, losses: cur.losses + sc.losses, draws: cur.draws + sc.draws });
        scores.delete(k);
      }
    },
    async listScores(period, key) {
      return [...scores.values()].filter((s) => s.period === period && s.key === key).map(copy);
    },
    async gamesFor(userIds, limit) {
      return [...games.values()]
        .filter((g) => g.userIds.some((id) => userIds.includes(id)))
        .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())
        .slice(0, limit)
        .map(copy);
    },
    async saveContact(msg) {
      contacts.push(copy(msg));
    },
    async getSupporter(playerId) {
      const s = supporters.get(playerId);
      return s ? copy(s) : null;
    },
    async saveSupporter(playerId, patch) {
      const cur = supporters.get(playerId);
      const base: Supporter = cur ?? { playerId, customerId: '', subscriptionId: '', plan: null, status: '', until: new Date(0), cancelAtPeriodEnd: false, showOnWall: false, since: new Date() };
      supporters.set(playerId, { ...base, ...copy(patch), playerId, since: base.since });
    },
    async listSupporters() {
      return [...supporters.values()].map(copy);
    },
    async deleteSupporter(playerId) {
      supporters.delete(playerId);
    },
    async retirePlayers(ids) {
      for (const id of ids) retired.add(id);
    },
    async retiredPlayers() {
      return [...retired];
    },
    async retireName(key) {
      retiredNames.add(key);
    },
    async retiredNames() {
      return [...retiredNames];
    },
    async deleteScores(userIds) {
      for (const [k, sc] of scores) if (userIds.includes(sc.userId)) scores.delete(k);
    },
    async markActive({ playerId, day, guest, at, games = 0 }) {
      const id = `${playerId}|${day}`;
      const cur = activity.get(id) ?? { playerId, day, guest, games: 0, firstSeen: at, lastSeen: at };
      activity.set(id, { ...cur, guest: cur.guest && guest, games: cur.games + games, lastSeen: at });
    },
    async activeOn(day) {
      return [...activity.values()].filter((a) => a.day === day).map(copy);
    },
    async dailyActive(from, to) {
      const days = new Map<string, { day: string; players: number; signedIn: number; played: number }>();
      for (const a of activity.values()) {
        if (a.day < from || a.day > to) continue;
        const d = days.get(a.day) ?? { day: a.day, players: 0, signedIn: 0, played: 0 };
        d.players++;
        if (!a.guest) d.signedIn++;
        if (a.games > 0) d.played++;
        days.set(a.day, d);
      }
      return [...days.values()];
    },
    async liveAnnouncements(now) {
      return announcements
        .map((a, i) => ({ ...copy(a), id: String(i) }))
        .filter((a) => a.active && (!a.startsAt || a.startsAt <= now) && (!a.endsAt || a.endsAt > now))
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    },
    async close() {},
  };
}
