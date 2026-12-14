import { system, world } from "@minecraft/server";

/**
 * Server info — a BedrockRelay plugin.
 * /serverinfo shows the world at a glance: that it's up, its name, how to join
 * it, server speed, uptime, who's on and the ten players who've played the
 * longest. Add live: True to keep it in a channel, updated every minute.
 *
 * The name, the join address, the invite link and how many can play come from
 * BedrockRelay itself (needs: ["world"]); everything else is read in the world.
 */

const PREFIX = "bedrockrelay:si:";
// Another plugin's playtime, when it has one, is the total shown, so they never disagree. Statistics first: it
// replaces Leaderboards, whose records stay in the world, frozen, after it's removed.
const STATISTICS = "statistics:m:";
const LEADERBOARDS = "bedrockrelay:lb:";
const TICKS_PER_SECOND = 20;
// BedrockRelay's own bot on a Realm carries this tag: it isn't a player, so it's never listed.
const BOT_TAG = "bedrockrelay:bot";
const isBot = (player) => { try { return player.hasTag(BOT_TAG); } catch { return false; } };
// Another pack's simulated player arrives as undefined.
const playersNow = () => world.getAllPlayers().filter((player) => player && !isBot(player));

const DEVICES = { Desktop: "🖥️", Mobile: "📱", Console: "🎮" };
const device = (player) => { try { return DEVICES[player.clientSystemInfo.platformType] ?? "❔"; } catch { return "❔"; } };

// A field holds 1,024 characters; this many names stays well inside it.
const MAX_NAMES = 30;
const TOP = 10;
// The ranking reads every player who ever joined, so it's worked out at most this often.
const RANK_EVERY_MS = 5 * 60 * 1000;

/** When this plugin loaded: the world's start, or the last /reload. */
const started = Date.now();

function duration(seconds) {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return "under 1m";
  const days = Math.floor(minutes / 1440), hours = Math.floor((minutes % 1440) / 60);
  return [days ? `${days}d` : "", days || hours ? `${hours}h` : "", `${minutes % 60}m`].filter(Boolean).join(" ");
}

/** Names go into Discord's markdown: keep an underscore from turning the rest italic. */
const plain = (name) => String(name).replace(/([\\_*~`|>])/g, "\\$1");

/* ---------------- Server speed: ticks per second over the last ten seconds ---------------- */

const samples = [];
let lastSample = Date.now();
system.runInterval(() => {
  const now = Date.now();
  samples.push(Math.min(20, 20000 / Math.max(1, now - lastSample)));
  if (samples.length > 10) samples.shift();
  lastSample = now;
}, 20);
const tps = () => (samples.length ? samples.reduce((sum, value) => sum + value, 0) / samples.length : 20);

/* ---------------- Our own playtime: { n: name, pt: seconds played }, saved every minute ---------------- */

const cache = new Map();
const dirty = new Set();

function read(key) {
  try { return JSON.parse(String(world.getDynamicProperty(key) ?? "null")); } catch { return null; }
}

function record(id) {
  let entry = cache.get(id);
  if (!entry) {
    entry = read(PREFIX + id) ?? {};
    cache.set(id, entry);
  }
  return entry;
}

system.runInterval(() => {
  for (const id of dirty) {
    try { world.setDynamicProperty(PREFIX + id, JSON.stringify(cache.get(id))); } catch { /* storage full: keep counting in memory */ }
  }
  dirty.clear();
}, 1200);

let lastCount = Date.now();
system.runInterval(() => {
  const now = Date.now();
  // Real seconds, capped so a stalled server doesn't hand out free hours.
  const seconds = Math.min(5, (now - lastCount) / 1000);
  lastCount = now;
  for (const player of playersNow()) {
    const entry = record(player.id);
    entry.pt = (entry.pt ?? 0) + seconds;
    entry.n = player.name;
    dirty.add(player.id);
  }
}, 20);

/* ---------------- The ranking: Statistics' playtime, else Leaderboards', else our own ---------------- */

let ranking = { at: 0, top: [] };

function ranked() {
  if (Date.now() - ranking.at < RANK_EVERY_MS) return ranking.top;
  let ids = [];
  try { ids = world.getDynamicPropertyIds(); } catch { /* nothing to rank */ }
  // One entry per name: a later source replaces an earlier one's.
  const byName = new Map();
  const put = (name, seconds) => {
    if (typeof name === "string" && name && typeof seconds === "number" && seconds > 0) byName.set(name.toLowerCase(), { name, seconds });
  };
  const hidden = new Set();
  for (const key of ids) if (key.startsWith(PREFIX)) { const entry = read(key); put(entry?.n, entry?.pt); }
  for (const key of ids) if (key.startsWith(LEADERBOARDS)) { const entry = read(key); put(entry?.n, entry?.pt); }
  for (const key of ids) {
    if (!key.startsWith(STATISTICS)) continue;
    const meta = read(key);
    // Statistics marks our Realm bot: it's nobody's playtime.
    if (meta?.b) { if (typeof meta.n === "string") hidden.add(meta.n.toLowerCase()); continue; }
    put(meta?.n, typeof meta?.s?.pt === "number" ? meta.s.pt / TICKS_PER_SECOND : undefined);
  }
  for (const name of hidden) byName.delete(name);
  ranking = { at: Date.now(), top: [...byName.values()].sort((a, b) => b.seconds - a.seconds).slice(0, TOP) };
  return ranking.top;
}

/** The top ten as a table in fixed-width type, so names and times line up. */
function table(top) {
  const width = Math.max(...top.map((entry) => entry.name.length));
  return top.map((entry, index) => `${String(index + 1).padStart(2)}. ${entry.name.padEnd(width)}  ${duration(entry.seconds)}`).join("\n");
}

/* ---------------- The command ---------------- */

export default {
  id: "serverinfo",
  name: "Server info",
  version: "1.0.0",
  description: "The world at a glance: its name, how to join, server speed, uptime, who's online and the top ten by playtime. Can stay in a channel, updated every minute.",
  commands: [
    {
      name: "serverinfo",
      description: "The world's name, how to join, who's online and top playtime",
      public: true,
      // live:True keeps it in the channel, updated every minute (the owner can change that).
      board: { every: 1 },
      // BedrockRelay tells us the world's name, join address, invite link and how many can play.
      needs: ["world"],
      options: [],
      run(_args, context) {
        const about = context?.world ?? {};
        const online = playersNow();
        const speed = tps();
        const fields = [
          { name: "Status", value: "🟢 Online", inline: true },
          { name: "Server speed", value: `${speed >= 19 ? "🟢" : speed >= 15 ? "🟡" : "🔴"} ${speed.toFixed(1)} TPS`, inline: true },
          { name: "Uptime", value: duration((Date.now() - started) / 1000), inline: true },
        ];
        if (about.address) fields.push({ name: "Address", value: `\`\`\`\n${String(about.address).replace(/`/g, "")}\n\`\`\`` });
        if (about.invite) fields.push({ name: about.kind === "realm" ? "Join the Realm" : "Invite link", value: String(about.invite) });

        const names = online.slice(0, MAX_NAMES).map((player) => `${device(player)} ${plain(player.name)}`);
        if (online.length > MAX_NAMES) names.push(`…and ${online.length - MAX_NAMES} more`);
        fields.push({
          name: `Players online: ${online.length}${about.maxPlayers ? `/${about.maxPlayers}` : ""}`,
          value: names.length ? names.join("\n") : "Nobody is playing right now.",
        });

        const top = ranked();
        if (top.length) fields.push({ name: `Top ${TOP} by playtime`, value: `\`\`\`\n${table(top)}\n\`\`\`` });

        return {
          embed: {
            color: 0x57f287,
            title: typeof about.name === "string" && about.name ? about.name : "Server info",
            fields,
          },
        };
      },
    },
  ],
};
