// Flow-sniper for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// Design, from measuring the kit's dev window (128k events, 1222 sampled
// coins, 24h of Nov 2-3 2026):
//   - A coin's price has already run ~1.4x off its create price by the time
//     a latency-2 buy can land, so chasing the open is hopeless; the edge is
//     in *which* launches keep running, not in being first.
//   - The signal that survives fees is the creator's own stake: launches
//     where the creator bought 0.1-1.0 SOL of their own coin in its first
//     slots, together with broad early buy flow (>= 5 distinct non-creator
//     buyers and >= 2 SOL net inflow), keep climbing far more often than the
//     rest. Launches the creator already sold, or with no creator buy at
//     all, mostly die. (Measured on the dev window with the kit's local
//     replay engine: this filter turns a -0.7 SOL strategy positive.)
//   - After the fill the average coin is flat to slightly down, so the exit
//     must be asymmetric: a stop loss, a first partial take-profit at +30%
//     that banks half of the fast spikes, and a trailing stop that lets the
//     few real runners pay for the many small losses; a hard time limit so
//     dead coins free their position slot. A position that is working may be
//     pyramided while the price keeps stepping up and flow stays positive.
//   - Guardrails: every buy is at least 0.01 SOL (a round trip that counts),
//     stakes are capped at 1% of the curve's real SOL, at most 5 positions
//     open, exposure capped.
//
// Deterministic: no clock, no randomness, no I/O; iteration only over
// insertion-ordered maps fed by the batch stream.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/agentfun-bot.ts';

export interface Params {
  /** Slots since CreateEvent before a first buy may be decided. */
  minAge: number;
  /** Slots since CreateEvent after which a first buy is no longer decided. */
  maxAge: number;
  /** SOL to put into one position in total (each buy still capped at 1% of real SOL). */
  stakeSol: number;
  /** Smallest buy worth paying the tx fee for (SOL). */
  minBuySol: number;
  /** Slippage allowed on buys (bps). */
  buySlipBps: number;
  /** Real SOL reserve window at decision time (SOL). */
  minRqSol: number;
  maxRqSol: number;
  /** Distinct non-creator buyers seen before entry, at least. */
  minBuyers: number;
  /** Net SOL (buys minus sells) over the entry window, at least. */
  minNetSol: number;
  /** Creator's own buys since creation: at least this many SOL (0 = off). */
  minDevBuySol: number;
  /** Creator's own buys since creation: at most this many SOL (0 = off). */
  maxDevBuySol: number;
  /** Price now over the create price: at most this multiple (0 = off). */
  maxRunup: number;
  /** Largest single non-creator sell seen, as a share of the real SOL reserve before it, at most. */
  maxBigSellShare: number;
  /** Skip the coin when the creator sold before entry. */
  skipDevSold: boolean;
  /** First take-profit: sell tp1Part of the position once it is worth tp1Bps over its cost (0 = off). */
  tp1Bps: number;
  tp1Part: number;
  /** After the first take-profit, the rest stops out at this much under its cost (bps). */
  slAfterTp1Bps: number;
  /** Exit when the position is worth this much over its cost (bps; 0 = off). */
  tpBps: number;
  /** Exit when it is worth this much under its cost (bps). */
  slBps: number;
  /** Trailing stop: once up at least trailArmBps, exit on a fall of trailBps from the best value. */
  trailArmBps: number;
  trailBps: number;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Add to a winning position: each add buys this much (SOL), at most maxAdds adds. */
  maxAdds: number;
  addSol: number;
  /** An add needs the price at least this much (bps) above the last buy's decision price. */
  addStepBps: number;
  /** An add waits this many slots after the previous buy was decided. */
  addDelay: number;
  /** An add needs the position's value at least this much over its cost (bps). */
  addIfUpBps: number;
  /** An add needs net SOL over the entry window at least this (SOL). */
  addNetSol: number;
  /** Most entries per coin over the run (after an exit, a fresh entry may be taken). */
  maxEntries: number;
  /** Slots to wait after an exit before the same coin may be bought again. */
  cooldown: number;
  /** Most SOL at cost across all positions at once. */
  maxExposureSol: number;
}

// The settings main.ts trades with. Chosen on the dev window with the kit's
// local replay engine (tools in the build session, not shipped), preferring
// settings whose profit survives removing the single best coin and whose
// drawdown stays under 2%: dev net +0.217 SOL over 76 coins, 176 fills,
// max drawdown 0.016, 19 winning round trips.
export const DEFAULT_PARAMS: Params = {
  minAge: 5,
  maxAge: 30,
  stakeSol: 0.1,
  minBuySol: 0.01,
  buySlipBps: 10_000,
  minRqSol: 0.3,
  maxRqSol: 30,
  minBuyers: 5,
  minNetSol: 2,
  minDevBuySol: 0.1,
  maxDevBuySol: 1.5,
  maxRunup: 0,
  maxBigSellShare: 1,
  skipDevSold: true,
  tp1Bps: 3000,
  tp1Part: 0.5,
  slAfterTp1Bps: 0,
  tpBps: 0,
  slBps: 500,
  trailArmBps: 1000,
  trailBps: 1500,
  maxHold: 300,
  exitOnDevSell: true,
  maxAdds: 2,
  addSol: 0.05,
  addStepBps: 500,
  addDelay: 5,
  addIfUpBps: 500,
  addNetSol: 0,
  maxEntries: 1,
  cooldown: 0,
  maxExposureSol: 10,
};

const LAMPORTS = 1e9;
/** Curve fees on a sell: protocol 95 bps + creator 30 bps. */
const SELL_FEE_BPS = 125;

interface Tick {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Coin {
  mint: Pubkey;
  created: number;
  creator: Pubkey;
  vq0: number;
  vt0: number;
  devBuy: number;
  devSold: boolean;
  buyers: Set<Pubkey>;
  bought: number;
  sold: number;
  bigSellShare: number;
  recent: Tick[];
  lastTradeSlot: number;
  entries: number;
  lastExit: number;
  done: boolean;
}

interface Held {
  opened: number;
  peakValue: number;
  invested: number;
  adds: number;
  lastBuySlot: number;
  lastBuyPrice: number;
  lastValue: number;
  tookTp1: boolean;
  exiting: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  const keep = Math.max(p.minAge, p.maxAge) + 5;

  const coinOf = (mint: Pubkey): Coin => {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        mint, created: -1, creator: '', vq0: 0, vt0: 1, devBuy: 0, devSold: false,
        buyers: new Set(), bought: 0, sold: 0, bigSellShare: 0, recent: [],
        lastTradeSlot: -1, entries: 0, lastExit: -1e12, done: false,
      };
      coins.set(mint, c);
    }
    return c;
  };

  /** Net SOL (buys minus sells) over the last `w` slots, and distinct buyers in it. */
  const flow = (c: Coin, now: number, w: number): { net: number; buyers: number } => {
    let net = 0;
    const buyers = new Set<string>();
    for (let i = c.recent.length - 1; i >= 0; i--) {
      const t = c.recent[i]!;
      if (t.slot <= now - w) break;
      net += t.buy ? t.sol : -t.sol;
      if (t.buy && t.user !== c.creator) buyers.add(t.user);
    }
    return { net, buyers: buyers.size };
  };

  /** What selling `tokens` against (vq, vt) pays after curve fees, in SOL. */
  const sellValueSol = (tokens: bigint, vq: bigint, vt: bigint): number => {
    if (tokens <= 0n || vt <= 0n) return 0;
    const q = Number((tokens * vq) / (vt + tokens)) / LAMPORTS;
    return q * (1 - SELL_FEE_BPS / 10_000);
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const c = coinOf(e.mint);
          // A CreateEvent opens a new curve: any state from an earlier life
          // of this mint (a resampled dataset can replay one) is stale.
          c.created = e.slot;
          c.creator = e.creator;
          c.vq0 = Number(e.virtual_quote_reserves);
          c.vt0 = Number(e.virtual_token_reserves);
          c.devBuy = 0;
          c.devSold = false;
          c.buyers = new Set();
          c.bought = 0;
          c.sold = 0;
          c.bigSellShare = 0;
          c.recent = [];
          c.lastTradeSlot = e.slot;
          c.entries = 0;
          c.lastExit = -1e12;
          c.done = false;
        } else if (e.event === 'TradeEvent') {
          const c = coinOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          c.recent.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves) });
          c.lastTradeSlot = e.slot;
          if (e.is_buy) {
            c.bought += sol;
            if (e.user === c.creator) c.devBuy += sol;
            else c.buyers.add(e.user);
          } else {
            c.sold += sol;
            if (e.user === c.creator) c.devSold = true;
            else {
              const rqBefore = (Number(e.real_quote_reserves) + Number(e.sol_amount)) / LAMPORTS;
              if (rqBefore > 0) c.bigSellShare = Math.max(c.bigSellShare, sol / rqBefore);
            }
          }
        } else {
          const c = coins.get(e.mint);
          if (c !== undefined) c.done = true;
        }
      }
      // Drop stale ticks.
      for (const c of coins.values()) {
        let cut = 0;
        while (cut < c.recent.length && c.recent[cut]!.slot <= now - keep) cut++;
        if (cut > 0) c.recent.splice(0, cut);
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingSell = new Set<Pubkey>();
      const pendingBuy = new Set<Pubkey>();
      for (const po of state.pending.values()) {
        if (po.order.side === 'sell') pendingSell.add(po.order.mint);
        else pendingBuy.add(po.order.mint);
      }

      // Fills bookkeeping: a harness close clears the held record.
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          const h = held.get(f.mint);
          if (h !== undefined) {
            held.delete(f.mint);
            const c = coins.get(f.mint);
            if (c !== undefined) c.lastExit = now;
          }
        }
      }

      // Exits first.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (pendingSell.has(mint)) continue;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = { opened: now, peakValue: 0, invested: Number(pos.cost_lamports) / LAMPORTS, adds: 0, lastBuySlot: now, lastBuyPrice: 0, lastValue: 0, tookTp1: false, exiting: false };
          held.set(mint, h);
        }
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? BigInt(mk.virtual_quote_reserves) : curve.virtual_quote_reserves;
        const vt = mk ? BigInt(mk.virtual_token_reserves) : curve.virtual_token_reserves;
        const value = sellValueSol(pos.token_amount, vq, vt) - tx;
        const basis = Number(pos.cost_lamports) / LAMPORTS + tx;
        if (value > h.peakValue) h.peakValue = value;
        h.lastValue = value;
        let exit = false;
        if (basis > 0) {
          if (p.tpBps > 0 && value >= basis * (1 + p.tpBps / 10_000)) exit = true;
          const sl = h.tookTp1 ? p.slAfterTp1Bps : p.slBps;
          if (value <= basis * (1 - sl / 10_000)) exit = true;
          if (h.peakValue >= basis * (1 + p.trailArmBps / 10_000) && value <= h.peakValue * (1 - p.trailBps / 10_000)) exit = true;
          if (!exit && !h.tookTp1 && p.tp1Bps > 0 && value >= basis * (1 + p.tp1Bps / 10_000)) {
            const part = (pos.token_amount * BigInt(Math.round(p.tp1Part * 10_000))) / 10_000n;
            if (part > 0n && part < pos.token_amount) {
              orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
              h.tookTp1 = true;
              h.peakValue = value;
              continue;
            }
          }
        }
        if (!exit && now - h.opened >= p.maxHold) exit = true;
        if (!exit && p.exitOnDevSell && c !== undefined && c.devSold) exit = true;
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (c !== undefined) {
          c.done = true;
          c.lastExit = now;
        }
        held.delete(mint);
      }

      // Entries and adds.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let open = state.committedPositionCount();
      let exposure = 0;
      for (const [mint, h] of held) exposure += h.invested;
      for (const c of coins.values()) {
        if (orders.length >= cap) break;
        if (c.done || c.created < 0) continue;
        const age = now - c.created;
        const curve = state.curves.get(c.mint);
        if (curve === undefined || curve.complete) continue;
        const h = held.get(c.mint);
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        if (h !== undefined) {
          // Pyramid into a working position only.
          if (p.maxAdds <= 0 || h.adds >= p.maxAdds || h.exiting) continue;
          if (!state.positions.has(c.mint) || pendingBuy.has(c.mint) || pendingSell.has(c.mint)) continue;
          if (now - h.lastBuySlot < p.addDelay) continue;
          if (price < h.lastBuyPrice * (1 + p.addStepBps / 10_000)) continue;
          if (h.lastValue < (Number(state.positions.get(c.mint)!.cost_lamports) / LAMPORTS) * (1 + p.addIfUpBps / 10_000)) continue;
          if (flow(c, now, p.maxAge).net < p.addNetSol) continue;
          const want = Math.min(p.addSol, p.stakeSol - h.invested);
          const capSol = Math.floor(Number(state.maxBuyLamports(c.mint))) / LAMPORTS;
          let amount = Math.min(capSol, want, p.maxExposureSol - exposure);
          if (amount > free - tx) amount = free - tx;
          if (amount < p.minBuySol) continue;
          orders.push({ side: 'buy', mint: c.mint, quote_lamports: BigInt(Math.floor(amount * LAMPORTS)), max_slippage_bps: p.buySlipBps });
          free -= amount + tx;
          exposure += amount;
          h.invested += amount;
          h.adds += 1;
          h.lastBuySlot = now;
          h.lastBuyPrice = price;
          continue;
        }
        // First buy: a young launch whose creator has skin in the game and
        // whose early tape shows broad, real buy flow.
        if (open >= state.hello.caps.max_open_positions) continue;
        if (age < p.minAge || age > p.maxAge) {
          if (age > p.maxAge) c.done = true;
          continue;
        }
        if (c.entries >= p.maxEntries || now - c.lastExit < p.cooldown) continue;
        if (p.skipDevSold && c.devSold) { c.done = true; continue; }
        if (p.minDevBuySol > 0 && c.devBuy < p.minDevBuySol) { c.done = true; continue; }
        if (p.maxDevBuySol > 0 && c.devBuy > p.maxDevBuySol) { c.done = true; continue; }
        if (c.bigSellShare > p.maxBigSellShare) { c.done = true; continue; }
        if (c.buyers.size < p.minBuyers) continue;
        const fl = flow(c, now, p.maxAge);
        if (fl.net < p.minNetSol || fl.buyers < p.minBuyers) continue;
        const rq = Number(curve.real_quote_reserves) / LAMPORTS;
        if (rq < p.minRqSol || rq > p.maxRqSol) continue;
        if (p.maxRunup > 0 && c.vq0 > 0 && c.vt0 > 0) {
          const runup = (price * c.vt0) / c.vq0;
          if (runup > p.maxRunup) { c.done = true; continue; }
        }
        const capSol = Math.floor(Number(state.maxBuyLamports(c.mint))) / LAMPORTS;
        let amount = Math.min(capSol, p.stakeSol, p.maxExposureSol - exposure);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: BigInt(Math.floor(amount * LAMPORTS)), max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        exposure += amount;
        open += 1;
        c.entries += 1;
        held.set(c.mint, { opened: now, peakValue: 0, invested: amount, adds: 0, lastBuySlot: now, lastBuyPrice: price, lastValue: 0, tookTp1: false, exiting: false });
      }
      return orders;
    },
  };
}
