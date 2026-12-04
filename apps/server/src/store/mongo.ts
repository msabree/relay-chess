import { MongoClient, type Collection, type Document } from 'mongodb';
import type { Activity, AnnouncementDoc, ContactMessage, DailyActive, GameRecord, Score, Store, Supporter } from './types';

const strip = <T extends Document>(d: T | null) => {
  if (!d) return null;
  const { _id, ...rest } = d;
  return rest;
};

/**
 * MongoDB store. Uses new collections so nothing from the account era is
 * touched: `recent_games` (kept forever, so we can count and review every game)
 * and `scores` (deleted after their day or week is over).
 */
export async function createMongoStore(url: string, dbName: string): Promise<Store> {
  const client = new MongoClient(url);
  await client.connect();
  const db = client.db(dbName);
  const games: Collection<GameRecord> = db.collection('recent_games');
  const scores: Collection<Score> = db.collection('scores');
  const contact: Collection<ContactMessage> = db.collection('contact-us');
  const announcements: Collection<AnnouncementDoc> = db.collection('announcements');
  const retired: Collection<{ _id: string; at: Date }> = db.collection('retired_players');
  const supporters: Collection<Omit<Supporter, 'playerId'> & { _id: string }> = db.collection('supporters');
  const retiredNames: Collection<{ _id: string; at: Date }> = db.collection('retired_names');
  const activity: Collection<Activity> = db.collection('activity');

  // Games used to expire after 30 days. Drop that TTL index if an older deploy created it.
  await games.dropIndex('timestamp_1').catch(() => {});

  await Promise.all([
    games.createIndex({ roomId: 1 }, { unique: true }),
    games.createIndex({ timestamp: 1 }),
    games.createIndex({ userIds: 1, timestamp: -1 }),
    scores.createIndex({ period: 1, key: 1, userId: 1 }, { unique: true }),
    scores.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    activity.createIndex({ playerId: 1, day: 1 }, { unique: true }),
    activity.createIndex({ day: 1 }),
  ]);

  return {
    kind: 'mongo',
    db,
    async saveGame(game) {
      await games.updateOne({ roomId: game.roomId }, { $setOnInsert: game }, { upsert: true });
    },
    async getGame(roomId) {
      return strip(await games.findOne({ roomId })) as GameRecord | null;
    },
    async setAnalysis(roomId, analysis) {
      await games.updateOne({ roomId }, { $set: { analysis } });
    },
    async countGames() {
      // Reads collection metadata, no scan.
      return games.estimatedDocumentCount();
    },
    async addScore({ outcome, period, key, userId, name, expiresAt }) {
      await scores.updateOne(
        { period, key, userId },
        {
          $set: { name, expiresAt },
          $inc: { wins: outcome === 'win' ? 1 : 0, losses: outcome === 'loss' ? 1 : 0, draws: outcome === 'draw' ? 1 : 0 },
        },
        { upsert: true },
      );
    },
    async mergeScores(from, into, name) {
      for (const sc of await scores.find({ userId: from }).toArray()) {
        await scores.updateOne(
          { period: sc.period, key: sc.key, userId: into },
          { $set: { name, expiresAt: sc.expiresAt }, $inc: { wins: sc.wins, losses: sc.losses, draws: sc.draws } },
          { upsert: true },
        );
        // only what was moved: a game finishing in between is merged on the next pass
        await scores.deleteOne({ _id: sc._id });
      }
    },
    async listScores(period, key) {
      const docs = await scores.find({ period, key }).toArray();
      return docs.map((d) => strip(d) as Score);
    },
    async gamesFor(userIds, limit) {
      const docs = await games.find({ userIds: { $in: userIds } }, { projection: { gameHistory: { $slice: -1 }, analysis: 0 } }).sort({ timestamp: -1 }).limit(limit).toArray();
      return docs.map((d) => strip(d) as GameRecord);
    },
    async saveContact(msg) {
      await contact.insertOne(msg);
    },
    async getSupporter(playerId) {
      const d = await supporters.findOne({ _id: playerId });
      if (!d) return null;
      const { _id, ...rest } = d;
      return { ...rest, playerId: _id };
    },
    async saveSupporter(playerId, patch) {
      const defaults = { customerId: '', subscriptionId: '', plan: null, status: '', until: new Date(0), cancelAtPeriodEnd: false, showOnWall: false };
      const onInsert = Object.fromEntries(Object.entries(defaults).filter(([k]) => !(k in patch)));
      await supporters.updateOne({ _id: playerId }, { $set: patch, $setOnInsert: { ...onInsert, since: new Date() } }, { upsert: true });
    },
    async listSupporters() {
      return (await supporters.find({}).toArray()).map(({ _id, ...rest }) => ({ ...rest, playerId: _id }));
    },
    async deleteSupporter(playerId) {
      await supporters.deleteOne({ _id: playerId });
    },
    async retirePlayers(ids) {
      if (!ids.length) return;
      await retired.bulkWrite(ids.map((id) => ({ updateOne: { filter: { _id: id }, update: { $setOnInsert: { at: new Date() } }, upsert: true } })));
    },
    async retiredPlayers() {
      return (await retired.find({}, { projection: { _id: 1 } }).toArray()).map((d) => d._id);
    },
    async retireName(key) {
      await retiredNames.updateOne({ _id: key }, { $setOnInsert: { at: new Date() } }, { upsert: true });
    },
    async retiredNames() {
      return (await retiredNames.find({}, { projection: { _id: 1 } }).toArray()).map((d) => d._id);
    },
    async deleteScores(userIds) {
      await scores.deleteMany({ userId: { $in: userIds } });
    },
    async markActive({ playerId, day, guest, at, games = 0 }) {
      await activity.updateOne(
        { playerId, day },
        // a guest who signs in during the day counts as signed in; it never flips back
        { $setOnInsert: { firstSeen: at, ...(guest ? { guest: true } : {}) }, $set: { lastSeen: at, ...(guest ? {} : { guest: false }) }, $inc: { games } },
        { upsert: true },
      );
    },
    async activeOn(day) {
      return (await activity.find({ day }).toArray()).map((d) => strip(d) as Activity);
    },
    async dailyActive(from, to) {
      const rows = await activity
        .aggregate<{ _id: string; players: number; signedIn: number; played: number }>([
          { $match: { day: { $gte: from, $lte: to } } },
          {
            $group: {
              _id: '$day',
              players: { $sum: 1 },
              signedIn: { $sum: { $cond: [{ $eq: ['$guest', false] }, 1, 0] } },
              played: { $sum: { $cond: [{ $gt: ['$games', 0] }, 1, 0] } },
            },
          },
        ])
        .toArray();
      return rows.map(({ _id, ...r }): DailyActive => ({ day: _id, ...r }));
    },
    async liveAnnouncements(now) {
      const docs = await announcements
        .find({
          active: true,
          $and: [
            { $or: [{ startsAt: { $exists: false } }, { startsAt: null }, { startsAt: { $lte: now } }] },
            { $or: [{ endsAt: { $exists: false } }, { endsAt: null }, { endsAt: { $gt: now } }] },
          ],
        })
        .sort({ order: 1, _id: 1 })
        .limit(5)
        .toArray();
      return docs.map(({ _id, ...d }) => ({ ...d, id: String(_id) }));
    },
    async close() {
      await client.close();
    },
  };
}
