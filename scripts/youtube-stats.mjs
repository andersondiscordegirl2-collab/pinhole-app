// Daily channel report, run by GitHub Actions (.github/workflows/daily-stats.yml).
// No Claude, no AI: it fetches public numbers from the YouTube Data API and applies simple rules.
//
// Needs YOUTUBE_API_KEY (a read-only API key, stored as a GitHub secret, never in the repo).
// Writes:
//   series/stats/history.json  every day's numbers per video (used to work out daily growth)
//   series/STATS.md            the report you read in the GitHub app
//   series/stats/latest.json   the same report as data, read by the phone app (pinhole-app repo)
// Paths can be changed with the env vars HIST, REPORT (empty = skip) and JSON_OUT.
//
// It can run as often as every 15 minutes: history only changes once a day.
// Run by hand: YOUTUBE_API_KEY=... node scripts/youtube-stats.mjs

import fs from "node:fs";
import path from "node:path";

const KEY = process.env.YOUTUBE_API_KEY;
const API = "https://youtube.googleapis.com/youtube/v3";
// Any one of our videos: used to find the channel, so new uploads are picked up automatically.
const SEED_VIDEO = "4Px_hkhwbog";
// Our own (non-legend) stories. Everything else counts as a real legend (the channel rule since 2026-12-13).
const ORIGINALS = new Set(["4Px_hkhwbog", "MWLqxLZiSPQ", "LIMPWlQbOsM"]);
const GOAL_STAYED = 60;

const HIST = process.env.HIST || "series/stats/history.json";
const REPORT = process.env.REPORT ?? "series/STATS.md";
const JSON_OUT = process.env.JSON_OUT || "series/stats/latest.json";

async function api(endpoint, params) {
  const url = `${API}/${endpoint}?${new URLSearchParams(params)}`;
  const res = await fetch(url, { headers: { "X-Goog-Api-Key": KEY } });
  if (!res.ok) throw new Error(`YouTube API ${endpoint}: ${res.status} ${await res.text()}`);
  return res.json();
}

// "PT1M5S" -> 65
const seconds = (iso) => {
  const m = /PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(iso || "") || [];
  return (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0);
};

async function fetchVideos() {
  const seed = await api("videos", { part: "snippet", id: SEED_VIDEO });
  const channelId = seed.items?.[0]?.snippet?.channelId;
  if (!channelId) throw new Error("Could not find the channel from the seed video");
  const ch = await api("channels", { part: "contentDetails,statistics", id: channelId });
  const uploads = ch.items[0].contentDetails.relatedPlaylists.uploads;
  const ids = [];
  let pageToken = "";
  do {
    const p = await api("playlistItems", { part: "contentDetails", playlistId: uploads, maxResults: "50", ...(pageToken && { pageToken }) });
    ids.push(...p.items.map((i) => i.contentDetails.videoId));
    pageToken = p.nextPageToken || "";
  } while (pageToken);
  const videos = [];
  for (let i = 0; i < ids.length; i += 50) {
    const v = await api("videos", { part: "snippet,statistics,contentDetails,status", id: ids.slice(i, i + 50).join(",") });
    for (const it of v.items) {
      videos.push({
        id: it.id,
        title: it.snippet.title.replace(/\s*#shorts?\b/gi, "").trim(),
        published: it.snippet.publishedAt,
        privacy: it.status.privacyStatus,
        secs: seconds(it.contentDetails.duration),
        views: +(it.statistics.viewCount || 0),
        likes: +(it.statistics.likeCount || 0),
        comments: +(it.statistics.commentCount || 0),
      });
    }
  }
  return { subs: +(ch.items[0].statistics.subscriberCount || 0), hiddenSubs: ch.items[0].statistics.hiddenSubscriberCount, videos };
}

const londonDate = (d = new Date()) => d.toLocaleDateString("en-CA", { timeZone: "Europe/London" });
const pretty = (s) => new Date(s + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
const fmt = (n) => (n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
const avg = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
const daysSince = (iso, now) => Math.floor((now - new Date(iso)) / 86400000);
const len = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
const bar = (n, max) => "█".repeat(Math.max(1, Math.round((n / (max || 1)) * 12)));

export function buildReport(data, history, now = new Date()) {
  const today = londonDate(now);
  // history keeps one "start of day" snapshot per day, saved by the first run of that day.
  // "Today" growth is measured from today's snapshot (or yesterday's on the first run of a day),
  // so the robot can run every 15 minutes without saving 96 snapshots a day.
  const days = Object.keys(history).filter((d) => d < today).sort();
  const prev = history[today] || (days.length ? history[days[days.length - 1]] : null);
  const weekAgoDay = days.filter((d) => daysSince(d + "T00:00:00Z", now) >= 7).pop();
  const weekAgo = weekAgoDay ? history[weekAgoDay] : null;

  const vids = data.videos.filter((v) => v.privacy === "public");
  const priv = data.videos.filter((v) => v.privacy !== "public");
  for (const v of vids) {
    v.day = prev?.videos?.[v.id] != null ? v.views - prev.videos[v.id] : null;
    v.week = weekAgo?.videos?.[v.id] != null ? v.views - weekAgo.videos[v.id] : null;
    v.age = daysSince(v.published, now);
    v.legend = !ORIGINALS.has(v.id);
  }
  vids.sort((a, b) => b.views - a.views);
  const total = vids.reduce((s, v) => s + v.views, 0);
  const totalDay = prev ? vids.reduce((s, v) => s + (v.day ?? v.views), 0) : null;
  const max = vids[0]?.views || 1;

  // --- simple rules: insights ---
  const ins = [];
  if (vids[0]) ins.push(`**Top Short:** ${vids[0].title} with ${fmt(vids[0].views)} views.`);
  const grow = vids.filter((v) => v.day != null).sort((a, b) => b.day - a.day)[0];
  if (grow && grow.day > 0) ins.push(`**Growing fastest today:** ${grow.title} (+${fmt(grow.day)} since yesterday).`);
  const leg = vids.filter((v) => v.legend && v.age >= 2), orig = vids.filter((v) => !v.legend && v.age >= 2);
  if (leg.length && orig.length) {
    const a = avg(leg.map((v) => v.views)), b = avg(orig.map((v) => v.views));
    ins.push(a >= b
      ? `**Real legends still win:** on average ${fmt(Math.round(a))} views, against ${fmt(Math.round(b))} for our own stories (${b ? (a / b).toFixed(1) + "x" : "many times"} more).`
      : `**Surprise:** our own stories now average more views (${fmt(Math.round(b))}) than legends (${fmt(Math.round(a))}). Worth telling Claude.`);
  }
  // Compare lengths among legends only, so "legend vs original" doesn't muddle it.
  const short = leg.filter((v) => v.secs <= 60), long = leg.filter((v) => v.secs > 60);
  if (short.length && long.length) {
    const a = avg(short.map((v) => v.views)), b = avg(long.map((v) => v.views));
    const close = Math.abs(a - b) <= 0.15 * Math.max(a, b);
    ins.push(`**Length (legends only):** a minute or less averages ${fmt(Math.round(a))} views, longer ones ${fmt(Math.round(b))}. ${close ? "About the same, so shorter is better: it is easier to watch to the end and replay." : a > b ? "Keep them under a minute." : "Longer ones get more views so far, but check their \"Stayed to watch\" too before changing the rule."}`);
  }
  // Most comments (at least 3), so one comment on a tiny video doesn't win.
  const talk = vids.filter((v) => v.comments >= 3).sort((a, b) => b.comments - a.comments || a.views - b.views)[0];
  if (talk) ins.push(`**Most talked about:** ${talk.title} (${talk.comments} comments on ${fmt(talk.views)} views). Its question card works: copy that style.`);

  // --- simple rules: to-dos ---
  const todo = [];
  const newest = [...vids].sort((a, b) => new Date(b.published) - new Date(a.published))[0];
  const gap = newest ? newest.age : 99;
  if (gap >= 3) todo.push(`**Post a new Short.** The last one went out ${gap} days ago. The goal is 2 or 3 a week, in the early evening.`);
  else todo.push(`**Next upload due in about ${Math.max(1, 3 - gap)} day${3 - gap === 1 ? "" : "s"}** to keep 2 or 3 a week.`);
  const names = (a) => a.slice(0, 3).map((v) => v.title).join(", ") + (a.length > 3 ? ` and ${a.length - 3} more` : "");
  const chat = vids.filter((v) => v.age <= 3 && v.comments > 0).sort((a, b) => b.comments - a.comments);
  if (chat.length) todo.push(`**Reply to comments** on your newest Shorts, most first: ${names(chat)}. Replies in the first days help YouTube push them.`);
  const check = vids.filter((v) => v.age >= 2 && v.age <= 14).sort((a, b) => new Date(b.published) - new Date(a.published));
  if (check.length) todo.push(`**Check "Stayed to watch"** in the YouTube Studio app for ${names(check)}, and send it to Claude next time you chat (goal ${GOAL_STAYED}%+).`);
  if (priv.length) todo.push(`**${priv.length} video${priv.length > 1 ? "s are" : " is"} not public:** ${priv.map((v) => v.title).join(", ")}.`);
  const m = now.getUTCMonth() + 1, d = now.getUTCDate();
  if (m === 12 && d <= 24) todo.push(`**Christmas is close.** Share the Krampus and Yule Cat Shorts now; after the 25th, nobody searches for them until next December.`);
  if ((m === 12 && d >= 20) || (m === 1 && d <= 10)) todo.push(`**Plan a January legend** so the channel has something new once Christmas searches stop.`);
  if (m === 10 && d <= 25) todo.push(`**Halloween is coming:** the biggest horror month. Have 3 or 4 Shorts ready.`);
  todo.push(`**When you next chat with Claude,** say "update my app" for deeper ideas on what to make next.`);

  const md = [];
  md.push(`# Pinhole Horror daily report`, ``, `*Updated ${pretty(today)}, automatically by the GitHub robot (no Claude usage).*`, ``);
  md.push(`| Total views | Since yesterday | Public Shorts | Subscribers |`, `|---|---|---|---|`);
  md.push(`| **${fmt(total)}** | ${totalDay == null ? "first day of tracking" : (totalDay >= 0 ? "+" : "") + fmt(totalDay)} | ${vids.length} | ${data.hiddenSubs ? "hidden" : fmt(data.subs)} |`, ``);
  md.push(`## Do next`, ``, ...todo.map((t, i) => `${i + 1}. ${t}`), ``);
  md.push(`## What the numbers say`, ``, ...(ins.length ? ins.map((t) => `- ${t}`) : ["- Not enough data yet."]), ``);
  md.push(`## Every Short`, ``, `| Short | Views | Today | 7 days | Likes | Comments | Length | Type |`, `|---|---|---|---|---|---|---|---|`);
  for (const v of vids) md.push(`| ${v.title} | ${fmt(v.views)} ${bar(v.views, max)} | ${v.day == null ? "-" : "+" + fmt(v.day)} | ${v.week == null ? "-" : "+" + fmt(v.week)} | ${v.likes} | ${v.comments} | ${len(v.secs)} | ${v.legend ? "legend" : "original"} |`);
  md.push(``, `"Stayed to watch" isn't here: YouTube only shows it to someone logged in as you, so check it in the YouTube Studio app.`, ``);
  const json = {
    updated: today, at: now.toISOString(),
    total, totalDay, subs: data.hiddenSubs ? null : data.subs, count: vids.length,
    todos: todo, insights: ins,
    videos: vids.map(({ id, title, published, secs, views, likes, comments, day, week, legend }) => ({ id, title, published, secs, views, likes, comments, day, week, legend })),
  };
  return { md: md.join("\n"), json };
}

async function main() {
  if (!KEY) {
    console.error("YOUTUBE_API_KEY is missing. Add it as a GitHub secret (see series/uploading.md).");
    process.exit(1);
  }
  const data = await fetchVideos();
  const history = fs.existsSync(HIST) ? JSON.parse(fs.readFileSync(HIST, "utf8")) : {};
  const { md, json } = buildReport(data, history);
  if (!history[londonDate()]) history[londonDate()] = { subs: data.subs, videos: Object.fromEntries(data.videos.map((v) => [v.id, v.views])) };
  fs.mkdirSync(path.dirname(HIST), { recursive: true });
  fs.writeFileSync(HIST, JSON.stringify(history, null, 1) + "\n");
  if (REPORT) fs.writeFileSync(REPORT, md);
  fs.mkdirSync(path.dirname(JSON_OUT), { recursive: true });
  fs.writeFileSync(JSON_OUT, JSON.stringify(json, null, 1) + "\n");
  console.log(md);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e.message); process.exit(1); });
