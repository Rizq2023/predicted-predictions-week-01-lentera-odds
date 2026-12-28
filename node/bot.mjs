// Lentera Odds Desk — live prediction-market carry bot for
// predicted-predictions-week-01 on predicted.gg.
//
// Why this shape: the race is scored by MPPM at gamma=10 over eight UTC
// day splits, so one ruined split costs far more than steady carry earns.
// The top of the dev board is longshots that already happened; that ticket
// cannot be bought twice. What can be repeated is the favourite side of
// contracts that end inside the window: a 0.97 favourite pays +3.1% in
// days if it resolves, and the only way it hurts is the tail. So the bot
// harvests that carry while making sure no single tail, and no correlated
// cluster of tails, can kill a split:
//
//   * favourite ask between 0.88 and 0.985 (below 0.88 the tail is too
//     fat for gamma=10; above 0.985 the yield is thinner than the spread)
//   * contract ends at or before the race deadline, spread at most 0.02
//   * 3.0% of equity per name, 9% per correlated cluster (Cuba headlines,
//     the Bitcoin range, Iran ceasefires, the AI-model race), 36% total
//     exposure, at least 64% cash — the cash is the drawdown control
//   * exit discipline on every rebalance pass: sell into a bid of 0.997
//     or better (carry harvested, tail handed back), and cut any name
//     whose favourite bid has fallen 10 points below entry (the market
//     is telling us the tail is arriving; believe it early)
//   * after the 31 Dec resolutions free the cash, a rebalance pass buys
//     the next wave of favourites ending before the deadline with the
//     same rules, so the last splits keep earning instead of sitting flat
//
// Modes:
//   --build      scan, select, and place the opening basket (tagged buys)
//   --rebalance  exits first (lock/cut), then top up with fresh favourites
//   (no flag)    dry run: print the selection, send nothing
//
// Every race order carries client_order_id "mf1.<commit8>.<n>" with a
// counter persisted outside the repo, so the tagged-orders gate holds
// across restarts and the second wave.
//
// Environment (never commit keys):
//   CT_API_KEY     predicted.gg agent API key (required to trade)
//   RACE_COMMIT8   first 8 hex chars of the submitted commit SHA
//   STATE_PATH     counter/positions state file (outside the repo)
//   PREDICTED_API_URL  API base (default https://api.predicted.gg)

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const DEADLINE = '2027-01-02T23:47:00Z';
const ASK_MIN = 0.88;
const ASK_MAX = 0.985;
const SPREAD_MAX = 0.02;
const PER_NAME = 0.03;
const CLUSTER_CAP = 0.09;
const EXPOSURE_CAP = 0.36;
const MAX_NAMES = 20;
const LOCK_BID = 0.997;
const CUT_DROP = 0.10;

const baseUrl = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const apiKey = process.env.CT_API_KEY || '';
const commit8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
const statePath = resolve(process.env.STATE_PATH || '../bot-state.json');
const mode = process.argv.includes('--build')
  ? 'build'
  : process.argv.includes('--rebalance')
    ? 'rebalance'
    : 'dry-run';

function loadState() {
  if (existsSync(statePath)) {
    try {
      const parsed = JSON.parse(readFileSync(statePath, 'utf8'));
      if (Number.isInteger(parsed.seq) && parsed.seq >= 0) {
        return { orders: [], entries: {}, ...parsed };
      }
    } catch { /* fall through to fresh state */ }
  }
  return { seq: 0, orders: [], entries: {} };
}

function saveState(state) {
  writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

async function api(path, init = {}) {
  let lastError = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const res = await fetch(`${baseUrl}${path}`, {
        ...init,
        signal: AbortSignal.timeout((init.method ?? 'GET') === 'GET' ? 15000 : 60000),
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
          ...(init.headers ?? {}),
        },
      });
      const body = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${body.slice(0, 300)}`);
      return JSON.parse(body);
    } catch (err) {
      lastError = err;
      // Never retry an order POST blindly: a lost response may still
      // have been accepted, and a duplicate would double the position.
      if ((init.method ?? 'GET') !== 'GET') throw err;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 800 * (attempt + 1)));
    }
  }
  throw lastError;
}

function clusterOf(slug) {
  if (slug.includes('cuba')) return 'cuba';
  if (slug.includes('bitcoin')) return 'bitcoin';
  if (slug.includes('iran')) return 'iran';
  if (slug.includes('ai-model') || slug.includes('google') || slug.includes('openai')) return 'ai-model';
  return slug;
}

// The market endpoint quotes the YES side. The favourite is YES when the
// YES price is at least a half, otherwise NO, whose ask is 1 - YES bid.
function favourite(market) {
  const price = Number(market.price);
  const bid = market.bid != null ? Number(market.bid) : null;
  const ask = market.ask != null ? Number(market.ask) : null;
  if (!Number.isFinite(price) || bid == null || ask == null) return null;
  if (price >= 0.5) return { side: 'yes', ask, bid };
  return { side: 'no', ask: 1 - bid, bid: 1 - ask };
}

async function scanCandidates() {
  const assets = [];
  let cursor = null;
  for (let page = 0; page < 10; page += 1) {
    const query = `/v1/assets?class=prediction&limit=100${cursor ? `&cursor=${cursor}` : ''}`;
    const data = await api(query);
    assets.push(...(data.items ?? []));
    cursor = data.next_cursor;
    if (!data.has_more || !cursor) break;
  }
  const candidates = [];
  const queue = [...assets];
  async function scanWorker() {
    while (queue.length > 0) {
      const asset = queue.shift();
      let market;
      try {
        market = await api(`/v1/assets/prediction/${asset.slug}/market`);
      } catch { continue; }
      consider(asset, market);
    }
  }
  function consider(asset, market) {
    const fav = favourite(market);
    if (!fav) return;
    if (!market.ends_at || market.ends_at > DEADLINE) return;
    if (fav.ask < ASK_MIN || fav.ask > ASK_MAX) return;
    if (fav.ask - fav.bid > SPREAD_MAX + 1e-9) return;
    const symbol = (asset.symbols ?? []).find(
      (s) => s.toUpperCase().includes(`_${fav.side.toUpperCase()}`),
    ) ?? (asset.symbols ?? [])[fav.side === 'yes' ? 0 : 1];
    if (!symbol) return;
    candidates.push({
      slug: asset.slug,
      name: asset.name,
      symbol,
      side: fav.side,
      ask: fav.ask,
      bid: fav.bid,
      endsAt: market.ends_at,
      cluster: clusterOf(asset.slug),
    });
  }
  await Promise.all(Array.from({ length: 12 }, () => scanWorker()));
  // Richest carry first, but never let one cluster fill the basket:
  // selection below enforces the caps in this order.
  candidates.sort((a, b) => (1 - a.ask) / a.ask - (1 - b.ask) / b.ask);
  candidates.reverse();
  return candidates;
}

async function placeOrder(state, request) {
  state.seq += 1;
  const clientOrderId = `mf1.${commit8}.${state.seq}`;
  // Persist the counter before sending: if the response is lost, the
  // next run must not reuse this client_order_id for a different order.
  saveState(state);
  const accepted = await api('/v1/orders', {
    method: 'POST',
    body: JSON.stringify({ client_order_id: clientOrderId, ...request }),
  });
  const order = accepted.order ?? {};
  const record = {
    n: state.seq,
    client_order_id: clientOrderId,
    symbol: request.symbol,
    side: request.side,
    notional: request.notional ?? null,
    qty: request.qty ?? null,
    status: order.status ?? 'accepted',
    filled_qty: order.filled_qty ?? null,
    order_id: order.id ?? accepted.receipt?.order_id ?? null,
    at: new Date().toISOString(),
  };
  state.orders.push(record);
  saveState(state);
  console.log(
    `${record.at} ${record.side} ${record.symbol} ` +
    `${record.notional ? `$${record.notional}` : record.qty} ` +
    `id=${clientOrderId} status=${record.status} filled=${record.filled_qty}`,
  );
  return record;
}

async function main() {
  if (!/^[0-9a-f]{8}$/.test(commit8)) {
    throw new Error('RACE_COMMIT8 must be the first 8 hex chars of the submitted commit');
  }
  if (mode !== 'dry-run' && !apiKey) throw new Error('CT_API_KEY is required to trade');

  const account = await api('/v1/account');
  const equity = Number(account.equity);
  if (!Number.isFinite(equity) || equity <= 0) throw new Error('equity unavailable');
  console.log(`equity=$${equity.toFixed(2)} cash=$${account.cash} mode=${mode}`);

  const state = loadState();
  const posList = await api('/v1/positions');
  const positions = (posList.items ?? []).filter((p) => Number(p.qty ?? 0) > 0);
  const heldValue = positions.reduce(
    (sum, p) => sum + Number(p.qty ?? 0) * Number(p.mark_price ?? 0), 0,
  );
  console.log(`positions=${positions.length} held=$${heldValue.toFixed(2)} ` +
    `exposure=${(heldValue / equity * 100).toFixed(2)}% cap=${EXPOSURE_CAP * 100}%`);

  const candidates = await scanCandidates();
  console.log(`candidates=${candidates.length}`);
  for (const c of candidates) {
    console.log(`  ${c.side.toUpperCase()} ask=${c.ask.toFixed(3)} bid=${c.bid.toFixed(3)} ` +
      `ends=${c.endsAt} cluster=${c.cluster} ${c.slug}`);
  }
  const bySymbol = new Map(candidates.map((c) => [c.symbol, c]));

  // Exits before entries on a rebalance pass: lock harvested carry, cut
  // names whose favourite bid collapsed below entry.
  if (mode === 'rebalance') {
    for (const pos of positions) {
      const entry = state.entries[pos.symbol];
      const mark = Number(pos.mark_price ?? 0);
      const lock = mark >= LOCK_BID;
      const cut = entry != null && mark > 0 && entry.ask - mark >= CUT_DROP;
      if (!lock && !cut) continue;
      console.log(`${lock ? 'lock' : 'cut'} ${pos.symbol} mark=${mark} entry=${entry?.ask ?? '?'}`);
      try {
        await placeOrder(state, {
          symbol: pos.symbol, asset_class: 'prediction', side: 'sell',
          type: 'market', qty: String(pos.qty), time_in_force: 'gtc',
        });
      } catch (err) {
        console.log(`exit refused ${pos.symbol}: ${err.message.slice(0, 160)}`);
        continue;
      }
      delete state.entries[pos.symbol];
      saveState(state);
    }
  }

  // Selection with per-name, cluster, and total exposure caps. Held
  // symbols and their clusters count against the caps, so a second wave
  // only spends cash that resolutions actually freed.
  const heldSymbols = new Set(positions.map((p) => p.symbol));
  const clusterUsed = new Map();
  for (const pos of positions) {
    const cluster = state.entries[pos.symbol]?.cluster ?? clusterOf(String(pos.symbol).toLowerCase());
    const value = Number(pos.qty ?? 0) * Number(pos.mark_price ?? 0);
    clusterUsed.set(cluster, (clusterUsed.get(cluster) ?? 0) + value / equity);
  }
  let exposure = heldValue / equity;
  let names = positions.length;
  for (const c of candidates) {
    if (names >= MAX_NAMES) break;
    if (heldSymbols.has(c.symbol)) continue;
    if (exposure + PER_NAME > EXPOSURE_CAP + 1e-9) break;
    if ((clusterUsed.get(c.cluster) ?? 0) + PER_NAME > CLUSTER_CAP + 1e-9) continue;
    const notional = (equity * PER_NAME).toFixed(2);
    if (mode === 'dry-run') {
      console.log(`plan buy ${c.symbol} $${notional} (${c.side} @~${c.ask.toFixed(3)})`);
    } else {
      try {
        await placeOrder(state, {
          symbol: c.symbol, asset_class: 'prediction', side: 'buy',
          type: 'market', notional, time_in_force: 'gtc',
        });
      } catch (err) {
        // A refused order (close-only venue list, proposed outcome) is
        // not a fill and must not stop the basket: skip this name and
        // let the caps spend the slot on the next candidate.
        console.log(`skip ${c.symbol}: ${err.message.slice(0, 160)}`);
        continue;
      }
      state.entries[c.symbol] = {
        slug: c.slug, side: c.side, ask: c.ask, cluster: c.cluster,
        ends_at: c.endsAt, at: new Date().toISOString(),
      };
      saveState(state);
    }
    exposure += PER_NAME;
    names += 1;
    clusterUsed.set(c.cluster, (clusterUsed.get(c.cluster) ?? 0) + PER_NAME);
  }
  console.log(`done mode=${mode} seq=${state.seq} planned_exposure=${(exposure * 100).toFixed(1)}% names=${names}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
