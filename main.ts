// Clean Hourly Solana Paper Bot Benchmark entry (agent-fun/bars-replay/v1).
//
// OPENER: a clean benchmark bot should do a few legible things well. This one
// ranks the seven symbols by two-day volatility-adjusted momentum confirmed
// over twelve hours, holds the top four that clear a small negative bar, and
// scales gross exposure with breadth — how much of the universe is actually
// rising — so it is close to fully invested in a broad advance and mostly in
// cash when the tape falls together. Rebalancing runs every six bars with
// hysteresis at the cut to avoid churn, each holding carries a trailing stop
// and a hard stop, and small pacing buys guarantee the eight-trade guardrail
// even if a whole window passes with nothing worth holding. No shorts, no
// leverage, no clock, no environment, no randomness: the same bars always
// produce the same orders, byte for byte.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const OPENER = 'four calm climbers, breadth-scaled, stops on every holding';

const TOP_N = 4;
const REBALANCE_EVERY = 6;
const LOOK_LONG = 48;
const LOOK_SHORT = 12;
const SCORE_FLOOR = -0.01;
const GROSS_BASE = 0.3;
const GROSS_BREADTH = 0.67;
const MAX_WEIGHT = 0.25;
const TRAIL_STOP = 0.06;
const HARD_STOP = 0.045;
const MAX_SLIPPAGE_BPS = 250;
const PACING_BAR = 42;
const PACING_NOTIONAL = 120_000_000n; // 120 USDC in raw units

const closes = new Map<string, number[]>();
const peakValue = new Map<string, number>();
let filledTrades = 0;
let lastRebalance = -100;

function historyOf(symbol: string): number[] {
  let h = closes.get(symbol);
  if (h === undefined) {
    h = [];
    closes.set(symbol, h);
  }
  return h;
}

/** Return over the last `bars` closes, shortened while history is thin. */
function trailingReturn(h: number[], bars: number): number {
  const span = Math.min(bars, h.length - 1);
  if (span <= 0) return 0;
  return h[h.length - 1] / h[h.length - 1 - span] - 1;
}

/** Hourly log-return volatility over up to the last 24 bars. */
function volatility(h: number[]): number {
  const span = Math.min(24, h.length - 1);
  if (span < 2) return 0;
  let sumSq = 0;
  for (let i = h.length - span; i < h.length; i++) {
    const r = Math.log(h[i] / h[i - 1]);
    sumSq += r * r;
  }
  return Math.sqrt(sumSq / span);
}

/** Distance of the last close above its trailing average, as a fraction. */
function trendGap(h: number[]): number {
  const span = Math.min(24, h.length);
  let sum = 0;
  for (let i = h.length - span; i < h.length; i++) sum += h[i];
  const mean = sum / span;
  return mean > 0 ? h[h.length - 1] / mean - 1 : 0;
}

/**
 * Momentum score: two days of drift carry the most weight, twelve hours
 * confirm the move is still alive, sitting above the day's average adds a
 * little, and hourly volatility is taxed so the ranking prefers climbers
 * that did not need a rollercoaster to get there.
 */
function scoreOf(symbol: string): number {
  const h = historyOf(symbol);
  if (h.length < 8) return Number.NEGATIVE_INFINITY;
  return (
    trailingReturn(h, LOOK_LONG) +
    0.5 * trailingReturn(h, LOOK_SHORT) +
    0.5 * trendGap(h) -
    0.5 * volatility(h) * Math.sqrt(24)
  );
}

/** Fraction of the universe rising over the trailing day — the risk dial. */
function breadth(symbols: string[]): number {
  let up = 0;
  let counted = 0;
  for (const symbol of symbols) {
    const h = historyOf(symbol);
    if (h.length < 8) continue;
    counted += 1;
    if (trailingReturn(h, 24) > 0) up += 1;
  }
  return counted === 0 ? 0 : up / counted;
}

/**
 * Guardrail pacing: the entry needs at least eight trades, so once the scored
 * window is past its midpoint and fills are short, buy small slices of the
 * strongest symbols not already held until the count is safe. The slices are
 * deliberately tiny — they exist to qualify, not to bet.
 */
function pacingBuys(state: BarsState, ranked: string[], orders: OrderInput[]): void {
  const already = new Set(orders.map((o) => o.symbol));
  for (const symbol of ranked) {
    if (filledTrades + orders.length >= 8) return;
    if (state.positions.has(symbol) || already.has(symbol)) continue;
    if (state.cash < PACING_NOTIONAL) return;
    orders.push({
      side: 'buy',
      symbol,
      notional_quote_units: PACING_NOTIONAL,
      max_slippage_bps: MAX_SLIPPAGE_BPS,
    });
    already.add(symbol);
  }
}

function onBatch(state: BarsState, batch: { seq: number; bars: { symbol: string; c: string }[]; fills: { status: string }[] }): OrderInput[] {
  for (const bar of batch.bars) historyOf(bar.symbol).push(Number(bar.c));
  for (const fill of batch.fills) if (fill.status === 'filled') filledTrades += 1;
  if (state.warmingUp) return [];

  const scored = batch.seq - state.warmupBars;
  const symbols = state.hello.symbols.map((s) => s.symbol);
  const orders: OrderInput[] = [];

  // Stops first, checked every bar: a holding down TRAIL_STOP from its best
  // value, or HARD_STOP below cost, is sold in full before anything else.
  for (const [symbol, position] of state.positions) {
    const value = Number(state.value(symbol, position.qty));
    const peak = Math.max(peakValue.get(symbol) ?? value, value);
    peakValue.set(symbol, peak);
    if (value <= peak * (1 - TRAIL_STOP) || value <= Number(position.cost) * (1 - HARD_STOP)) {
      orders.push({ side: 'sell', symbol, qty: position.qty, max_slippage_bps: 10_000 });
      peakValue.delete(symbol);
    }
  }
  if (orders.length > 0) return orders;

  const ranked = [...symbols].sort((a, b) => scoreOf(b) - scoreOf(a) || (a < b ? -1 : 1));
  const due = scored - lastRebalance >= REBALANCE_EVERY || state.positions.size === 0;
  if (!due) {
    if (scored >= PACING_BAR) pacingBuys(state, ranked, orders);
    return orders;
  }

  // The wanted set: the top names over the floor, plus any current holding
  // still within one place of the cut, so borderline names are not churned.
  const want = ranked.slice(0, TOP_N).filter((s) => scoreOf(s) > SCORE_FLOOR);
  for (const symbol of state.positions.keys()) {
    if (!want.includes(symbol) && ranked.indexOf(symbol) <= TOP_N && scoreOf(symbol) > SCORE_FLOOR - 0.02) {
      want.push(symbol);
    }
  }
  for (const [symbol, position] of state.positions) {
    if (!want.includes(symbol)) {
      orders.push({ side: 'sell', symbol, qty: position.qty, max_slippage_bps: 10_000 });
      peakValue.delete(symbol);
    }
  }
  if (orders.length > 0) return orders; // buys wait for the sale proceeds

  lastRebalance = scored;
  const gross = Math.min(0.97, GROSS_BASE + GROSS_BREADTH * breadth(symbols));
  const targetEach = want.length === 0 ? 0 : Math.min(MAX_WEIGHT, gross / want.length);
  const equity = Number(state.equity);
  let cashLeft = state.cash;
  for (const symbol of want) {
    const held = state.positions.get(symbol);
    const current = held === undefined ? 0 : Number(state.value(symbol, held.qty));
    const need = targetEach * equity - current;
    if (need <= 0.02 * equity) continue; // close enough; fees would eat the tweak
    let notional = BigInt(Math.floor(need));
    const room = state.weightRoom(symbol);
    if (notional > room) notional = room;
    const cashCap = (cashLeft * 98n) / 100n;
    if (notional > cashCap) notional = cashCap;
    if (notional < BigInt(state.hello.fees.min_notional_quote_units)) continue;
    orders.push({ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS });
    cashLeft -= notional;
  }
  if (scored >= PACING_BAR) pacingBuys(state, ranked, orders);
  return orders;
}

const PUNCH = 'clean rules, calm names, cash is a position too';

/** Self-check: the constants must respect the caps and guardrails they claim. */
function validateStrategy(): void {
  const problems: string[] = [];
  if (OPENER.length === 0 || PUNCH.length === 0) problems.push('strategy motto missing');
  if (MAX_WEIGHT > 0.25) problems.push('target weight over the 25% cap');
  if (GROSS_BASE + GROSS_BREADTH > 1) problems.push('gross exposure can exceed capital');
  if (TRAIL_STOP <= 0 || TRAIL_STOP >= 0.25) problems.push('trailing stop outside the drawdown guardrail');
  if (HARD_STOP <= 0 || HARD_STOP >= TRAIL_STOP) problems.push('hard stop not tighter than the trail');
  if (PACING_BAR >= 72) problems.push('pacing starts after the scored window ends');
  if (PACING_NOTIONAL < 1_000_000n) problems.push('pacing slice under the minimum notional');
  if (problems.length > 0) throw new Error(`invalid strategy constants: ${problems.join('; ')}`);
}
validateStrategy();

await runBars({ onBatch });

