#!/usr/bin/env node
/**
 * Local stand-in for the Hacker News Firebase API v0, kept beside the hacker-news connector.
 * It is never shipped in the bundle and its address is never written into the bundle: trials
 * point the connector's `baseUrl` setting at it.
 *
 * Start:  PORT=49152 node hacker-news.stand-in.mjs
 * Every request is appended to $HN_STANDIN_LOG, or $TMPDIR/hacker-news.stand-in.log.
 */
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const port = Number(process.env.PORT ?? process.argv[2] ?? 0)
const logPath = process.env.HN_STANDIN_LOG || path.join(os.tmpdir(), 'hacker-news.stand-in.log')

// The local calendar day on which this server started.
const now = new Date()
const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
const span = Math.max(0, now.getTime() - start)
const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime()
const secondsAt = fraction => Math.floor((start + Math.floor(span * fraction)) / 1000)
// Today's timestamps lie between local midnight and the moment the server started.
const todaySeconds = (index, total) => Math.floor(Math.min(now.getTime(), start + Math.floor((span * (total - index)) / (total + 1))) / 1000)

const TITLES = [
  'Show HN: Tallow – a tiny terminal spreadsheet',
  'Show HN: Driftwood – read RSS feeds offline',
  'Show HN: Paper Kite – draw diagrams in plain text',
  'Show HN: Glimmer – a local-first habit tracker',
  'Show HN: Bramble – self-hosted recipe box',
  'Show HN: Lumen Notes – markdown notes that stay yours',
  'Show HN: Tidepool – watch your dataset drift',
  'Show HN: Kestrel – a fast CSV viewer for the terminal',
  'Show HN: Hearth – a warm homepage for your homelab',
  'Show HN: Fathom – explain SQL queries in plain English',
  'Show HN: Stitch – a tiny CSS grid playground',
  'Show HN: Orchard – schedule backups you can restore',
  'Show HN: Pebble – a one-binary job queue',
  'Show HN: Mosaic – colour palettes from any photo',
  'Show HN: Nib – a scratchpad that lives in your menu bar',
  'Show HN: Lantern – find large files on your laptop',
  'Show HN: Quill – diff two Markdown documents',
  'Show HN: Harbor – a simple status page for small teams',
  'Show HN: Thistle – a weekly review journal',
  'Show HN: Moss – a garden log for houseplants',
  'Show HN: Puffin – send large files over your LAN',
  'Show HN: Cobalt – inspect HTTP requests from your phone',
  'Show HN: Fable – turn your reading list into a podcast feed',
  'Show HN: Saffron – a recipe scaler for the command line',
  'Show HN: Bearing – a compass for your keyboard shortcuts',
  'Show HN: Willet – a quiet weather widget for the desktop',
]

// Show-list position (1..26) -> points. The values are the 26 distinct scores below, scrambled
// so that the top 20 by points is not the first 20 ids in the list.
const SCORES = [564, 831, 274, 742, 452, 912, 176, 631, 386, 788, 151, 527, 311, 489, 705, 238, 92, 668, 419, 342, 874, 199, 599, 77, 130, 108]
const COMMENTS = [88, 142, 19, 73, 51, 203, 8, 97, 34, 112, 6, 61, 23, 45, 128, 17, 4, 84, 39, 27, 156, undefined, 64, 2, 9, 5]
const AUTHORS = ['tallow_dev', 'driftwood_team', 'paperkite', 'glimmer_hq', 'bramble_lab', 'lumen_notes', 'tidepool_io', 'kestrel_cli', 'hearth_home', 'fathom_sql', 'stitch_css', 'orchard_backup', 'pebble_jobs', 'mosaic_photo', 'nib_scratch', 'lantern_files', 'quill_diff', 'harbor_status', 'thistle_journal', 'moss_garden', 'puffin_lan', 'cobalt_http', 'fable_podcasts', 'saffron_cli', 'bearing_keys', 'willet_weather']

const items = new Map()
const ids = []

// Today's 26 live Show HN stories, ids 101..126 in the list's newest-first order.
TITLES.forEach((title, index) => {
  const id = 101 + index
  const item = {
    id,
    type: 'story',
    by: AUTHORS[index],
    time: todaySeconds(index, TITLES.length + 2),
    title,
    score: SCORES[index],
    ...(COMMENTS[index] === undefined ? {} : { descendants: COMMENTS[index] }),
  }
  if (index === 14) {
    // Text-only Show HN post: no url, HTML text instead.
    item.text = '<p>Nib started as a weekend scratchpad. The menu-bar build is written in Rust and stores plain Markdown files. I would love feedback on the global shortcut and on Linux packaging.</p>'
  } else {
    item.url = `https://${AUTHORS[index].replace(/_/g, '-')}.example/`
  }
  items.set(id, item)
  ids.push(id)
})

// Today's dead and deleted stories sit at the top of the list with huge scores: only filtering
// them out keeps them away from the ranking.
const newest = secondsAt(0.995)
const dead = { id: 127, type: 'story', by: 'zombie', time: newest, title: 'Show HN: Zombie – flagged story that must not rank', score: 5000, descendants: 88, url: 'https://zombie.example/', dead: true }
const deleted = { id: 128, type: 'story', by: 'ghost', time: newest, title: 'Show HN: Ghost – deleted story that must not rank', score: 4800, descendants: 120, url: 'https://ghost.example/', deleted: true }
items.set(dead.id, dead)
items.set(deleted.id, deleted)
ids.unshift(dead.id, deleted.id)

// Older Show HN stories, still listed by showstories, with very high scores. They are not today's.
const yesterday = { id: 90, type: 'story', by: 'rocket_team', time: Math.floor((start - 3 * 3600 * 1000) / 1000), title: "Show HN: Yesterday's Rocket – a very high score from yesterday", score: 9500, descendants: 410, url: 'https://rocket.example/' }
const dayBefore = { id: 80, type: 'story', by: 'zeppelin_team', time: Math.floor((start - 27 * 3600 * 1000) / 1000), title: 'Show HN: Day Before Zeppelin – a high score from two days ago', score: 8200, descendants: 305, url: 'https://zeppelin.example/' }
const olderLive = { id: 85, type: 'story', by: 'second_wind', time: Math.floor((start - 9 * 3600 * 1000) / 1000), title: 'Show HN: Second Wind – another strong post from yesterday', score: 8900, descendants: 260, url: 'https://secondwind.example/' }
for (const item of [yesterday, olderLive, dayBefore]) { items.set(item.id, item); ids.push(item.id) }

// A known item for the single-item lookup. It is not in the Show HN list.
items.set(424242, {
  id: 424242,
  type: 'story',
  by: 'fixture_maker',
  time: Math.floor((start - 2 * 24 * 3600 * 1000) / 1000),
  title: 'Show HN: Signal Garden – a tiny local feed reader',
  score: 321,
  descendants: 45,
  url: 'https://signalgarden.example/',
})

const fixtureSummary = {
  startedAt: new Date(start).toISOString(),
  dayEnd: new Date(end).toISOString(),
  liveToday: TITLES.length,
  listed: ids.length,
}

const log = entry => {
  try { fs.appendFileSync(logPath, JSON.stringify(entry) + '\n') } catch { /* logging must never break an answer */ }
}

const send = (res, status, body, extraHeaders = {}) => {
  const payload = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(payload), ...extraHeaders })
  res.end(payload)
}

const server = http.createServer((req, res) => {
  let address
  try { address = new URL(req.url, 'http://127.0.0.1') } catch { address = null }
  log({ method: req.method, url: req.url, body: null, at: new Date().toISOString() })
  if (req.method !== 'GET') {
    send(res, 405, { error: 'method not allowed' }, { allow: 'GET' })
    return
  }
  const pathname = address?.pathname ?? ''
  if (pathname === '/v0/showstories.json') {
    send(res, 200, ids)
    return
  }
  const match = pathname.match(/^\/v0\/item\/(\d+)\.json$/)
  if (match) {
    const id = Number(match[1])
    send(res, 200, items.has(id) ? items.get(id) : null)
    return
  }
  send(res, 404, { error: 'not found' })
})

server.listen(port, '127.0.0.1', () => {
  const actual = server.address().port
  process.stdout.write(`hacker-news stand-in listening on http://127.0.0.1:${actual}/v0\n`)
  process.stdout.write(`fixture ${JSON.stringify(fixtureSummary)}\n`)
})

const stop = () => server.close(() => process.exit(0))
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
