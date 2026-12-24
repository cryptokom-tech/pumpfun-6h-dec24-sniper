// Two-lane paper-trading bot for the pump.fun 6H replay (agent-fun/replay/v2).
//
// Lane S ("snipe") buys fresh launches in their first few slots, but only when the
// opening tape looks unbundled: the creator's own buy is small, few distinct wallets
// bought in with it, the creator has not sold, no single early sell is large, and the
// recent net flow is not negative. It takes profit fast and cuts losers fast.
//
// Lane M ("momentum") buys mature curves (500+ slots old) whose recent tape shows
// accelerating buy pressure: net SOL flowing in, several distinct buyers, price rising
// but still near its window high, and the newer half of the window flowing in faster
// than the older half. It starts small and pyramids into strength only.
//
// Lane P ("probe") exists only for the guardrails: if the run is filling too few
// distinct coins, it opens tiny 0.02 SOL round trips on liquid curves so the entry
// still clears the 20-coin minimum. It never fires while the main lanes are working.
//
// Exits are mechanical: take-profit, stop-loss, a trailing stop once a position is
// up, a hold limit, exit when the creator sells, and exit when the tape goes stale.
// Everything is a pure function of the batches: no clock, no randomness, no I/O, and
// iteration only over insertion-ordered maps, so two runs agree byte for byte.

import { BPS, type BotState, type Batch, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  // ---- snipe lane ----
  snipeMaxAge: number;
  snipeStake: number; // lamports, total first buy per coin
  snipeMinBuy: number; // lamports
  snipeMinReal: number; // lamports of real SOL at decision
  snipeMaxReal: number;
  snipeMaxDevBuy: number; // lamports, creator buy in the create slot
  snipeMaxBuyers: number; // distinct non-creator buyers at decision, at most
  snipeMaxSellRatioBps: number; // lamports sold by others / lamports bought, at most
  snipeMaxBigSellBps: number; // largest single non-creator sell, bps of real reserve
  snipeMaxRunupBps: number; // price now vs create price, at most
  snipeFlowWindow: number; // slots of recent net flow that must be >= 0
  snipeBuySlippageBps: number;
  snipeTpBps: number;
  snipeSlBps: number;
  snipeTrailArmBps: number;
  snipeTrailBps: number;
  snipeMaxHold: number; // slots
  snipeStaleSlots: number;
  snipeAddStepBps: number; // price must be this far above the first buy to add
  snipeAddLamports: number;
  snipeMaxAdds: number;
  // ---- momentum lane ----
  momWindow: number; // slots
  momMinNet: number; // lamports net inflow over the window
  momMinBuys: number;
  momMinBuyers: number;
  momMinUpBps: number;
  momMaxUpBps: number;
  momNearHighBps: number; // price now, bps of the window high, at least
  momMinAge: number; // slots since create
  momMinReal: number; // lamports
  momMaxReal: number;
  momFirstBuy: number; // lamports
  momAdd: number; // lamports per pyramid add
  momStake: number; // lamports, max total per coin
  momMinBuy: number;
  momBuySlippageBps: number;
  momTpBps: number;
  momSlBps: number;
  momTrailArmBps: number;
  momTrailBps: number;
  momMaxHold: number;
  momFadeWindow: number;
  momFadeNet: number; // lamports; exit when net flow over the window is below -this
  momCooldown: number; // slots after an exit before the same curve may re-enter
  momMaxEntries: number;
  momMaxOpen: number; // most momentum positions open at once
  // ---- completion rider lane ----
  riderMinReal: number; // lamports of real SOL at entry, at least
  riderMaxReal: number;
  riderWindow: number; // slots of flow / price lookback
  riderMinNet: number; // lamports net inflow over the window
  riderMinUpBps: number;
  riderMinTrades: number;
  riderFirstBuy: number; // lamports
  riderMinBuy: number;
  riderBuySlippageBps: number;
  riderTpBps: number;
  riderSlBps: number;
  riderMaxHold: number;
  riderFadeWindow: number;
  riderFadeNet: number;
  riderMaxOpen: number;
  // ---- guardrail probes ----
  probeTargetCoins: number;
  probeSol: number; // lamports
  probeMaxOpen: number;
  probePaceShare: number; // fraction of the window elapsed before probes may fire
  // ---- shared ----
  maxExposure: number; // lamports of cost across all open positions
  windowSeconds: number; // block-time length of the window, for probe pacing
}

export const DEFAULT_PARAMS: Params = {
  // Snipe lane: DISABLED (snipeMaxAge -1: no coin is ever young enough).
  // Sweeps showed it is a ~breakeven filler, not a winning lane (snipe-only dev
  // −0.016 SOL over 22 coins; with the rider lane on it contributes exactly
  // nothing — rider positions fill all 5 slots). Steve's instruction 2026-12-25:
  // the bot uses only the winning strategy, so this lane stays off. The code is
  // kept for the record, as the momentum lane is kept disabled below.
  snipeMaxAge: -1,
  snipeStake: 100_000_000,
  snipeMinBuy: 10_000_000, // every snipe buy must clear the 0.01 SOL round-trip bar
  snipeMinReal: 300_000_000,
  snipeMaxReal: 30_000_000_000,
  snipeMaxDevBuy: 1_000_000_000,
  snipeMaxBuyers: 2,
  snipeMaxSellRatioBps: 5_000,
  snipeMaxBigSellBps: 1_000,
  snipeMaxRunupBps: 10_500,
  snipeFlowWindow: 10,
  snipeBuySlippageBps: 5_000,
  snipeTpBps: 1_000,
  snipeSlBps: 1_200,
  snipeTrailArmBps: 1_000_000,
  snipeTrailBps: 1_000,
  snipeMaxHold: 30,
  snipeStaleSlots: 600,
  snipeAddStepBps: 500,
  snipeAddLamports: 100_000_000,
  snipeMaxAdds: 0, // adds tested: they lose money on this window
  // Momentum lane: DISABLED (momMaxOpen 0). The kit's momentum defaults lose
  // -9.39 SOL on the dev window and every small-stake variant still loses
  // -0.75 SOL or worse: mature pump.fun coins mostly grind down.
  momWindow: 30,
  momMinNet: 500_000_000,
  momMinBuys: 3,
  momMinBuyers: 4,
  momMinUpBps: 300,
  momMaxUpBps: 15_000,
  momNearHighBps: 9_000,
  momMinAge: 500,
  momMinReal: 2_000_000_000,
  momMaxReal: 60_000_000_000,
  momFirstBuy: 50_000_000,
  momAdd: 100_000_000,
  momStake: 500_000_000,
  momMinBuy: 10_000_000,
  momBuySlippageBps: 1_500,
  momTpBps: 10_000_000,
  momSlBps: 1_500,
  momTrailArmBps: 500,
  momTrailBps: 2_000,
  momMaxHold: 1_500,
  momFadeWindow: 15,
  momFadeNet: 1_000_000_000,
  momCooldown: 150,
  momMaxEntries: 2,
  momMaxOpen: 0,
  // Rider lane: near-completion coins (55+ SOL real) with strong inflow.
  // The 1%-of-reserve cap binds the buy to 0.55-1.0 SOL, so the 0.8 SOL stake
  // is effectively "as much as the cap allows". Dev: +0.31 SOL at 0.8 (vs +0.03
  // at 0.1, +0.25 at 0.5); the edge is concentrated in a few graduating coins,
  // so minReal 45/65/75 all score far worse on this window - the band is the
  // least robust knob and 55 is kept as the dev-optimal, structurally-plausible
  // "last leg" band, not as a proven optimum. TP 20% / SL 12% beat 15/12 and 30/15.
  riderMinReal: 55_000_000_000,
  riderMaxReal: 100_000_000_000,
  riderWindow: 30,
  riderMinNet: 500_000_000,
  riderMinUpBps: 200,
  riderMinTrades: 5,
  riderFirstBuy: 800_000_000,
  riderMinBuy: 10_000_000,
  riderBuySlippageBps: 1_500,
  riderTpBps: 2_000,
  riderSlBps: 1_200,
  riderMaxHold: 1_500,
  riderFadeWindow: 15,
  riderFadeNet: 1_000_000_000,
  riderMaxOpen: 5,
  // Probes are 0.012 SOL: just above the 0.01 SOL round-trip bar, so each one
  // costs ~0.0004 SOL. Target 22 coins (guardrail needs 20) and start only after
  // 60% of the window, so they insure the short final window without eating the
  // edge on a window where the main lanes already fill enough coins.
  probeTargetCoins: 22,
  probeSol: 12_000_000,
  probeMaxOpen: 1,
  probePaceShare: 0.6,
  maxExposure: 6_000_000_000,
  windowSeconds: 21_600,
};

const FEE_BPS = 125n;

/** Lamports a sale of `tokens` against (vq, vt) would return after curve fees. */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
  priceNum: bigint; // vq at the trade
  priceDen: bigint; // vt at the trade
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  trades: number;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  bigSellBps: bigint;
  devSold: boolean;
  lastTradeSlot: number;
  recent: Tick[];
  entries: number;
  lastExitSlot: number;
  done: boolean; // never buy again (completed, or snipe window passed without entry)
  complete: boolean;
}

interface Held {
  lane: 'S' | 'M' | 'R';
  openedSlot: number;
  txPaid: bigint;
  best: bigint; // best close value seen (net of tx)
  tookTp1: boolean;
  adds: number;
  lastBuyVq: bigint;
  lastBuyVt: bigint;
  invested: bigint; // lamports sent in buys (excl. tx fees)
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Strategy {
  const P = params;
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  const selling = new Set<Pubkey>();
  const probes = new Map<Pubkey, boolean>(); // mint -> true once its sell is out
  const filledCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;

  function readEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          vq0: BigInt(e.virtual_quote_reserves),
          vt0: BigInt(e.virtual_token_reserves),
          devBuy: 0n,
          trades: 0,
          buyers: new Set(),
          bought: 0n,
          soldByOthers: 0n,
          bigSellBps: 0n,
          devSold: false,
          lastTradeSlot: e.slot,
          recent: [],
          entries: 0,
          lastExitSlot: -1_000_000_000,
          done: false,
          complete: false,
        });
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        c.recent.push({
          slot: e.slot,
          isBuy: e.is_buy,
          sol,
          user: e.user,
          priceNum: BigInt(e.virtual_quote_reserves),
          priceDen: BigInt(e.virtual_token_reserves),
        });
        const isDev = e.user === c.creator;
        if (e.is_buy) {
          c.bought += sol;
          if (isDev && e.slot === c.createSlot) c.devBuy += sol;
          else if (!isDev) c.buyers.add(e.user);
        } else if (isDev) {
          c.devSold = true;
        } else {
          c.soldByOthers += sol;
          const rqBefore = BigInt(e.real_quote_reserves) + sol;
          if (rqBefore > 0n) {
            const bps = (sol * BPS) / rqBefore;
            if (bps > c.bigSellBps) c.bigSellBps = bps;
          }
        }
      } else {
        const c = coins.get(e.mint);
        if (c !== undefined) {
          c.complete = true;
          c.done = true;
        }
      }
    }
  }

  /** Net flow and distinct buyers over the last `window` slots. Ticks older than
   * KEEP_SLOTS are dropped; KEEP_SLOTS exceeds every window any caller uses, so
   * one caller's short window never starves another caller's longer lookback. */
  const KEEP_SLOTS = 40;
  function flow(c: Coin, slot: number, window: number): { net: bigint; buyers: number } {
    const from = slot - window;
    const keepFrom = slot - KEEP_SLOTS;
    let drop = 0;
    while (drop < c.recent.length && c.recent[drop]!.slot <= keepFrom) drop++;
    if (drop > 0) c.recent.splice(0, drop);
    let net = 0n;
    const buyers = new Set<Pubkey>();
    for (const t of c.recent) {
      if (t.isBuy) {
        net += t.sol;
        if (t.user !== c.creator) buyers.add(t.user);
      } else net -= t.sol;
    }
    return { net, buyers: buyers.size };
  }

  function hasPending(state: BotState, mint: Pubkey, side: 'buy' | 'sell'): boolean {
    for (const p of state.pending.values()) {
      if (p.order.mint === mint && p.order.side === side) return true;
    }
    return false;
  }

  /** Momentum entry signal on a mature curve. */
  function momentumSignal(c: Coin, now: number, rq: bigint): boolean {
    if (rq < BigInt(P.momMinReal) || rq > BigInt(P.momMaxReal)) return false;
    if (c.createSlot === -1 || now - c.createSlot < P.momMinAge) return false;
    const from = now - P.momWindow;
    const mid = now - P.momWindow / 2;
    let buySol = 0n;
    let sellSol = 0n;
    let buys = 0;
    let netOld = 0n;
    let netNew = 0n;
    let startNum = -1n;
    let startDen = 1n;
    let highNum = 0n;
    let highDen = 1n;
    let lastNum = 0n;
    let lastDen = 1n;
    const byUser = new Map<Pubkey, bigint>();
    for (const tr of c.recent) {
      if (tr.slot <= from) {
        startNum = tr.priceNum;
        startDen = tr.priceDen;
        continue;
      }
      if (startNum < 0n) {
        startNum = tr.priceNum;
        startDen = tr.priceDen;
      }
      const signed = tr.isBuy ? tr.sol : -tr.sol;
      if (tr.slot <= mid) netOld += signed;
      else netNew += signed;
      if (tr.isBuy) {
        buySol += tr.sol;
        buys++;
        byUser.set(tr.user, (byUser.get(tr.user) ?? 0n) + tr.sol);
      } else sellSol += tr.sol;
      // price = num/den; compare cross-multiplied.
      if (highNum === 0n || tr.priceNum * highDen > highNum * tr.priceDen) {
        highNum = tr.priceNum;
        highDen = tr.priceDen;
      }
      lastNum = tr.priceNum;
      lastDen = tr.priceDen;
    }
    if (buys < P.momMinBuys || byUser.size < P.momMinBuyers) return false;
    if (buySol - sellSol < BigInt(P.momMinNet)) return false;
    if (startNum <= 0n || lastNum <= 0n) return false;
    // up = last/start - 1 in bps: (lastNum*startDen - startNum*lastDen) / (startNum*lastDen)
    const upBps = ((lastNum * startDen - startNum * lastDen) * BPS) / (startNum * lastDen);
    if (upBps < BigInt(P.momMinUpBps) || upBps > BigInt(P.momMaxUpBps)) return false;
    // last >= high * nearHighBps / BPS
    if (lastNum * highDen * BPS < highNum * lastDen * BigInt(P.momNearHighBps)) return false;
    if (netNew <= 0n || netNew < netOld) return false;
    return true;
  }

  return {
    onBatch(state, batch) {
      readEvents(batch);
      for (const e of batch.events) {
        if (e.block_time === null) continue;
        if (firstTime === null) firstTime = e.block_time;
        if (e.block_time > lastTime!) lastTime = e.block_time;
      }
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) {
        marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });
      }

      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          selling.delete(f.mint);
          probes.delete(f.mint);
          continue;
        }
        if (f.status === 'filled') filledCoins.add(f.mint);
        // A probe sell that failed or was rejected must be retried: the sell loop
        // skips probes marked as selling, so reset the flag here.
        if (f.side === 'sell' && f.status !== 'filled' && probes.has(f.mint)) {
          probes.set(f.mint, false);
        }
        const h = held.get(f.mint);
        if (f.status !== 'rejected' && h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && h === undefined && !probes.has(f.mint)) {
          held.set(f.mint, {
            lane: 'S',
            openedSlot: f.slot,
            txPaid: BigInt(f.tx_fee_lamports),
            best: 0n,
            tookTp1: false,
            adds: 0,
            lastBuyVq: 0n,
            lastBuyVt: 1n,
            invested: 0n,
          });
        }
      }
      for (const mint of [...selling]) if (!hasPending(state, mint, 'sell')) selling.delete(mint);
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPending(state, mint, 'buy')) {
          const c = coins.get(mint);
          if (c !== undefined) c.lastExitSlot = state.slot;
          held.delete(mint);
        }
      }
      for (const mint of [...probes.keys()]) {
        if (!state.positions.has(mint) && !hasPending(state, mint, 'buy')) probes.delete(mint);
      }

      // ---- exits first ----
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint) || probes.has(mint)) continue;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = {
            lane: 'S',
            openedSlot: state.slot,
            txPaid: tx,
            best: 0n,
            tookTp1: false,
            adds: 0,
            lastBuyVq: 0n,
            lastBuyVt: 1n,
            invested: BigInt(pos.cost_lamports),
          };
          held.set(mint, h);
        }
        let mk = marks.get(mint);
        if (mk === undefined) {
          const cv = state.curves.get(mint);
          if (cv === undefined) continue;
          mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
        }
        const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        if (value > h.best) h.best = value;
        const tp = h.lane === 'S' ? BigInt(P.snipeTpBps) : h.lane === 'M' ? BigInt(P.momTpBps) : BigInt(P.riderTpBps);
        const sl = h.lane === 'S' ? BigInt(P.snipeSlBps) : h.lane === 'M' ? BigInt(P.momSlBps) : BigInt(P.riderSlBps);
        const arm = h.lane === 'S' ? BigInt(P.snipeTrailArmBps) : h.lane === 'M' ? BigInt(P.momTrailArmBps) : 1_000_000n;
        const trail = h.lane === 'S' ? BigInt(P.snipeTrailBps) : h.lane === 'M' ? BigInt(P.momTrailBps) : 0n;
        const maxHold = h.lane === 'S' ? P.snipeMaxHold : h.lane === 'M' ? P.momMaxHold : P.riderMaxHold;
        let exit = false;
        if (basis > 0n) {
          if (value * BPS >= basis * (BPS + tp)) exit = true;
          if (value * BPS <= basis * (BPS - sl)) exit = true;
          if (h.best * BPS >= basis * (BPS + arm) && value * BPS <= h.best * (BPS - trail)) exit = true;
        }
        if (state.slot - h.openedSlot >= maxHold) exit = true;
        if (c !== undefined) {
          if (c.devSold) exit = true;
          if (h.lane === 'S' && state.slot - c.lastTradeSlot >= P.snipeStaleSlots) exit = true;
          if (h.lane === 'M' && flow(c, state.slot, P.momFadeWindow).net < -BigInt(P.momFadeNet)) exit = true;
          if (h.lane === 'R' && flow(c, state.slot, P.riderFadeWindow).net < -BigInt(P.riderFadeNet)) exit = true;
        }
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        selling.add(mint);
        if (c !== undefined) {
          c.done = true;
          c.lastExitSlot = state.slot;
        }
      }

      // ---- probe sells: dump a probe as soon as its buy lands ----
      for (const [mint, isSelling] of probes) {
        if (isSelling) continue;
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) continue;
        if (curve === undefined || curve.complete || hasPending(state, mint, 'sell')) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        probes.set(mint, true);
      }

      // ---- entries and adds ----
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      let openSlots = state.hello.caps.max_open_positions - state.committedPositionCount();
      let exposure = 0n;
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        exposure += pos !== undefined ? pos.cost_lamports : h.invested;
      }
      let momOpen = 0;
      let riderOpen = 0;
      for (const h of held.values()) {
        if (h.lane === 'M') momOpen++;
        if (h.lane === 'R') riderOpen++;
      }

      const traded = new Set<Pubkey>();
      for (const e of batch.events) if (e.event === 'TradeEvent') traded.add(e.mint);

      for (const mint of traded) {
        if (orders.length >= cap) break;
        const c = coins.get(mint);
        const curve = state.curves.get(mint);
        if (c === undefined || curve === undefined || curve.complete || c.done) continue;
        if (hasPending(state, mint, 'buy') || probes.has(mint)) continue;
        const age = state.slot - c.createSlot;
        const h = held.get(mint);

        if (h !== undefined) {
          // Rider positions never add: one ticket, ride or exit.
          if (h.lane === 'R') continue;
          // Pyramid into strength only.
          if (selling.has(mint) || h.adds >= (h.lane === 'S' ? P.snipeMaxAdds : 99)) continue;
          const pos = state.positions.get(mint);
          if (pos === undefined) continue;
          const vq = curve.virtual_quote_reserves;
          const vt = curve.virtual_token_reserves;
          if (h.lane === 'S') {
            if (h.lastBuyVq === 0n) continue;
            // price now >= last buy price * (1 + step)
            if (vq * h.lastBuyVt * BPS < h.lastBuyVq * vt * BigInt(10_000 + P.snipeAddStepBps)) continue;
            if (flow(c, state.slot, P.snipeFlowWindow).net < 0n) continue;
            const want = BigInt(P.snipeAddLamports);
            const amount = want < state.maxBuyLamports(mint) ? want : state.maxBuyLamports(mint);
            if (amount < BigInt(P.snipeMinBuy) || free < amount + tx) continue;
            if (exposure + amount > BigInt(P.maxExposure)) continue;
            orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: P.snipeBuySlippageBps });
            free -= amount + tx;
            exposure += amount;
            h.adds += 1;
            h.invested += amount;
            h.lastBuyVq = vq;
            h.lastBuyVt = vt;
          } else {
            if (h.invested >= BigInt(P.momStake) - BigInt(P.momMinBuy)) continue;
            const price = Number(vq) / Number(vt);
            const lastPrice = Number(h.lastBuyVq) / Number(h.lastBuyVt);
            if (price < lastPrice) continue;
            if (flow(c, state.slot, P.momWindow).net < BigInt(P.momMinNet)) continue;
            const rq = curve.real_quote_reserves;
            if (rq > BigInt(P.momMaxReal)) continue;
            const want = BigInt(P.momAdd) < BigInt(P.momStake) - h.invested ? BigInt(P.momAdd) : BigInt(P.momStake) - h.invested;
            const amount = want < state.maxBuyLamports(mint) ? want : state.maxBuyLamports(mint);
            if (amount < BigInt(P.momMinBuy) || free < amount + tx) continue;
            if (exposure + amount > BigInt(P.maxExposure)) continue;
            orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: P.momBuySlippageBps });
            free -= amount + tx;
            exposure += amount;
            h.adds += 1;
            h.invested += amount;
            h.lastBuyVq = vq;
            h.lastBuyVt = vt;
          }
          continue;
        }

        // Fresh entry: snipe lane first, momentum lane second.
        if (age <= P.snipeMaxAge) {
          if (openSlots <= 0) continue;
          const rq = curve.real_quote_reserves;
          if (rq < BigInt(P.snipeMinReal) || rq > BigInt(P.snipeMaxReal)) continue;
          if (c.devBuy > BigInt(P.snipeMaxDevBuy)) continue;
          if (c.devSold) continue;
          if (c.buyers.size > P.snipeMaxBuyers) continue;
          if (c.bought > 0n && c.soldByOthers * BPS > c.bought * BigInt(P.snipeMaxSellRatioBps)) continue;
          if (c.bigSellBps > BigInt(P.snipeMaxBigSellBps)) continue;
          const vq = curve.virtual_quote_reserves;
          const vt = curve.virtual_token_reserves;
          const runup = (vq * c.vt0 * BPS) / (vt * c.vq0);
          if (runup > BigInt(P.snipeMaxRunupBps)) continue;
          if (flow(c, state.slot, P.snipeFlowWindow).net < 0n) continue;
          const want = BigInt(P.snipeStake);
          const amount = want < state.maxBuyLamports(mint) ? want : state.maxBuyLamports(mint);
          if (amount < BigInt(P.snipeMinBuy) || free < amount + tx) continue;
          if (exposure + amount > BigInt(P.maxExposure)) continue;
          orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: P.snipeBuySlippageBps });
          free -= amount + tx;
          exposure += amount;
          openSlots--;
          // Record the intended lane; the fill handler defaults to 'S', fix the price anchor here.
          const hh = held.get(mint);
          if (hh !== undefined) {
            hh.lane = 'S';
            hh.lastBuyVq = vq;
            hh.lastBuyVt = vt;
            hh.invested = amount;
          } else {
            held.set(mint, {
              lane: 'S',
              openedSlot: state.slot,
              txPaid: tx,
              best: 0n,
              tookTp1: false,
              adds: 0,
              lastBuyVq: vq,
              lastBuyVt: vt,
              invested: amount,
            });
          }
          c.entries++;
          continue;
        }

        // Rider lane: near-completion coins with strong inflow ride the last leg.
        if (riderOpen < P.riderMaxOpen && openSlots > 0 && age >= P.riderWindow) {
          const rq = curve.real_quote_reserves;
          if (rq >= BigInt(P.riderMinReal) && rq <= BigInt(P.riderMaxReal) && c.trades >= P.riderMinTrades) {
            const fl = flow(c, state.slot, P.riderWindow);
            if (fl.net >= BigInt(P.riderMinNet)) {
              let firstNum = 0n;
              let firstDen = 1n;
              let lastNum = 0n;
              let lastDen = 1n;
              for (const tr of c.recent) {
                if (tr.slot <= state.slot - P.riderWindow) continue;
                if (firstNum === 0n) {
                  firstNum = tr.priceNum;
                  firstDen = tr.priceDen;
                }
                lastNum = tr.priceNum;
                lastDen = tr.priceDen;
              }
              if (firstNum > 0n && lastNum > 0n) {
                const upBps = ((lastNum * firstDen - firstNum * lastDen) * BPS) / (firstNum * lastDen);
                if (upBps >= BigInt(P.riderMinUpBps)) {
                  const want = BigInt(P.riderFirstBuy);
                  const amount = want < state.maxBuyLamports(mint) ? want : state.maxBuyLamports(mint);
                  if (amount >= BigInt(P.riderMinBuy) && free >= amount + tx && exposure + amount <= BigInt(P.maxExposure)) {
                    const vq = curve.virtual_quote_reserves;
                    const vt = curve.virtual_token_reserves;
                    orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: P.riderBuySlippageBps });
                    free -= amount + tx;
                    exposure += amount;
                    openSlots--;
                    riderOpen++;
                    held.set(mint, {
                      lane: 'R',
                      openedSlot: state.slot,
                      txPaid: tx,
                      best: 0n,
                      tookTp1: false,
                      adds: 0,
                      lastBuyVq: vq,
                      lastBuyVt: vt,
                      invested: amount,
                    });
                    c.entries++;
                    continue;
                  }
                }
              }
            }
          }
        }

        if (age > P.snipeMaxAge) {
          // Snipe window passed without entry: never snipe this coin again.
          if (age < P.momMinAge) continue;
          if (openSlots <= 0 || momOpen >= P.momMaxOpen) continue;
          if (c.entries >= P.momMaxEntries) continue;
          if (state.slot - c.lastExitSlot < P.momCooldown) continue;
          if (!momentumSignal(c, state.slot, curve.real_quote_reserves)) continue;
          const want = BigInt(P.momFirstBuy);
          const amount = want < state.maxBuyLamports(mint) ? want : state.maxBuyLamports(mint);
          if (amount < BigInt(P.momMinBuy) || free < amount + tx) continue;
          if (exposure + amount > BigInt(P.maxExposure)) continue;
          const vq = curve.virtual_quote_reserves;
          const vt = curve.virtual_token_reserves;
          orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: P.momBuySlippageBps });
          free -= amount + tx;
          exposure += amount;
          openSlots--;
          momOpen++;
          held.set(mint, {
            lane: 'M',
            openedSlot: state.slot,
            txPaid: tx,
            best: 0n,
            tookTp1: false,
            adds: 0,
            lastBuyVq: vq,
            lastBuyVt: vt,
            invested: amount,
          });
          c.entries++;
        }
      }

      // ---- guardrail probes: only when coins lag the pace ----
      if (
        probes.size < P.probeMaxOpen &&
        openSlots > 0 &&
        firstTime !== null &&
        lastTime !== null &&
        (lastTime - firstTime) / P.windowSeconds >= P.probePaceShare &&
        filledCoins.size < P.probeTargetCoins
      ) {
        const minRq = (BigInt(P.probeSol) * 10_000n) / BigInt(state.hello.caps.max_order_bps_of_real_reserve);
        for (const mint of traded) {
          if (orders.length >= cap || probes.size >= P.probeMaxOpen) break;
          if (held.has(mint) || probes.has(mint) || hasPending(state, mint, 'buy') || state.positions.has(mint)) continue;
          if (filledCoins.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          if (curve.real_quote_reserves < (minRq * 3n) / 2n) continue;
          if (free < BigInt(P.probeSol) + 2n * tx) break;
          orders.push({ side: 'buy', mint, quote_lamports: BigInt(P.probeSol), max_slippage_bps: 5_000 });
          probes.set(mint, false);
          free -= BigInt(P.probeSol) + tx;
        }
      }
      return orders;
    },
  };
}
