import { runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

const LOOKBACK = 24;
const KEEP = 200;
const EMA_FAST = 8;
const EMA_SLOW = 24;
const ATR_PERIOD = 14;
const ADX_PERIOD = 14;
const RSI_PERIOD = 14;
const ADX_TREND = 20;
const ADX_RANGE = 15;
const RSI_LONG = 30;
const RSI_EXIT = 70;
const VOL_CHOP_MULT = 1.8;
const STOP_ATR_MULT = 2;
const TRAIL_ATR_MULT = 2;
const MAX_HOLD_BARS = 40;
const VOL_TARGET = 0.002;
const MIN_WEIGHT_BPS = 300n;
const MAX_WEIGHT_BPS = 2500n;
const MIN_NOTIONAL = 1000000n;
const SLIPPAGE_BPS = 150;
const MAX_OPEN_POSITIONS = 10;
const MAX_ORDERS_PER_BAR = 16;

interface SymState {
  c: number[];
  h: number[];
  l: number[];
  dxHistory: number[];
  volHistory: number[];
}
interface PosMeta {
  entry: number;
  high: number;
  bars: number;
}

const symState = new Map<string, SymState>();
const posMeta = new Map<string, PosMeta>();
let peakEquity = 0n;

function trim(arr: number[], max = KEEP): void {
  if (arr.length > max) arr.splice(0, arr.length - max);
}

function toNum(v: bigint | null): number | null {
  return v === null ? null : Number(v);
}

function ema(values: number[], period: number): number {
  if (values.length === 0) return 0;
  const alpha = 2 / (period + 1);
  let e = values[0];
  for (let i = 1; i < values.length; i++) e = alpha * values[i] + (1 - alpha) * e;
  return e;
}

function wilder(values: number[], period: number): number[] {
  const out: number[] = [];
  if (values.length < period) return out;
  let s = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  out.push(s);
  for (let i = period; i < values.length; i++) {
    s = (s * (period - 1) + values[i]) / period;
    out.push(s);
  }
  return out;
}

function atr(hs: number[], ls: number[], cs: number[], period: number): number {
  const trs: number[] = [];
  for (let i = 1; i < cs.length; i++) {
    trs.push(Math.max(hs[i] - ls[i], Math.abs(hs[i] - cs[i - 1]), Math.abs(ls[i] - cs[i - 1])));
  }
  const sm = wilder(trs, period);
  return sm.length === 0 ? 0 : sm[sm.length - 1];
}

function rsi(cs: number[], period: number): number {
  if (cs.length < period + 1) return 50;
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const ch = cs[i] - cs[i - 1];
    if (ch > 0) avgGain += ch; else avgLoss -= ch;
  }
  avgGain /= period;
  avgLoss /= period;
  for (let i = period + 1; i < cs.length; i++) {
    const ch = cs[i] - cs[i - 1];
    const g = ch > 0 ? ch : 0;
    const l = ch > 0 ? 0 : -ch;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
  }
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

function adxValue(hs: number[], ls: number[], cs: number[], period: number, dxHistory: number[]): number {
  const n = cs.length;
  if (n < period + 2) return 0;
  const trs: number[] = [];
  const pdms: number[] = [];
  const mdms: number[] = [];
  for (let i = 1; i < n; i++) {
    trs.push(Math.max(hs[i] - ls[i], Math.abs(hs[i] - cs[i - 1]), Math.abs(ls[i] - cs[i - 1])));
    const up = hs[i] - hs[i - 1];
    const down = ls[i - 1] - ls[i];
    pdms.push(up > down && up > 0 ? up : 0);
    mdms.push(down > up && down > 0 ? down : 0);
  }
  const sTR = wilder(trs, period);
  const sPD = wilder(pdms, period);
  const sMD = wilder(mdms, period);
  const m = sTR.length;
  if (m === 0) return 0;
  const lastTR = sTR[m - 1];
  if (lastTR <= 0) return 0;
  const plusDI = 100 * sPD[m - 1] / lastTR;
  const minusDI = 100 * sMD[m - 1] / lastTR;
  const denom = plusDI + minusDI;
  const dx = denom <= 0 ? 0 : 100 * Math.abs(plusDI - minusDI) / denom;
  dxHistory.push(dx);
  if (dxHistory.length < period) return 0;
  const adx = wilder(dxHistory, period);
  return adx.length === 0 ? 0 : adx[adx.length - 1];
}

function volatility(cs: number[], lookback: number): number {
  const start = Math.max(0, cs.length - lookback);
  const rets: number[] = [];
  for (let i = start + 1; i < cs.length; i++) rets.push(Math.log(cs[i] / cs[i - 1]));
  if (rets.length < 2) return 0;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const varv = rets.reduce((a, r) => a + (r - mean) * (r - mean), 0) / rets.length;
  return Math.sqrt(varv);
}

function onHello(state: BarsState): void {
  return;
}

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  try {
    const orders: OrderInput[] = [];
    const equity = state.equity;
    let runningCash = state.cash;
    if (equity > peakEquity) peakEquity = equity;
    const breakerActive = peakEquity > 0n && ((peakEquity - equity) * 10000n) / peakEquity >= 1500n;
    let openCount = 0;
    const positions = state.positions;
    const held = new Set<string>();
    for (const p of positions) {
      held.add(p.symbol);
      if (BigInt(p.qty) > 0n) openCount++;
    }
    for (const sym of posMeta.keys()) {
      if (!held.has(sym)) posMeta.delete(sym);
    }
    for (const bar of batch.bars) {
      let st = symState.get(bar.symbol);
      if (!st) {
        st = { c: [], h: [], l: [], dxHistory: [], volHistory: [] };
        symState.set(bar.symbol, st);
      }
      st.c.push(Number(bar.c));
      st.h.push(Number(bar.h));
      st.l.push(Number(bar.l));
      trim(st.c); trim(st.h); trim(st.l);
    }
    for (const sym of held) {
      const meta = posMeta.get(sym);
      const cp = toNum(state.close(sym));
      if (!meta) {
        if (cp !== null) posMeta.set(sym, { entry: cp, high: cp, bars: 0 });
      } else if (cp !== null) {
        meta.bars += 1;
        if (cp > meta.high) meta.high = cp;
      }
    }
    const toSell = new Set<string>();
    for (const sym of held) {
      const p = positions.get(sym)!;
      if (BigInt(p.qty) <= 0n) continue;
      if (breakerActive) { toSell.add(sym); continue; }
      const st = symState.get(sym);
      const meta = posMeta.get(sym);
      const cp = toNum(state.close(sym));
      if (!st || !meta || cp === null || st.c.length < ATR_PERIOD + 2) continue;
      const a = atr(st.h, st.l, st.c, ATR_PERIOD);
      const stop = meta.entry - STOP_ATR_MULT * a;
      const trail = meta.high - TRAIL_ATR_MULT * a;
      let exit = cp <= Math.max(stop, trail);
      if (meta.bars >= MAX_HOLD_BARS) exit = true;
      const rsiVal = rsi(st.c, RSI_PERIOD);
      if (rsiVal > RSI_EXIT) exit = true;
      const adxVal = adxValue(st.h, st.l, st.c, ADX_PERIOD, st.dxHistory);
      const es = ema(st.c, EMA_SLOW);
      if (adxVal > ADX_TREND && cp < es) exit = true;
      if (exit) toSell.add(sym);
    }
    let runningOpen = openCount;
    for (const bar of batch.bars) {
      if (breakerActive) break;
      const sym = bar.symbol;
      if (held.has(sym) || toSell.has(sym)) continue;
      if (runningOpen >= MAX_OPEN_POSITIONS) break;
      if (orders.length >= MAX_ORDERS_PER_BAR) break;
      const st = symState.get(sym);
      if (!st || st.c.length < ADX_PERIOD + 2) continue;
      const cp = toNum(state.close(sym));
      if (cp === null) continue;
      const prevClose = st.c[st.c.length - 2];
      const ef = ema(st.c, EMA_FAST);
      const es = ema(st.c, EMA_SLOW);
      const atrVal = atr(st.h, st.l, st.c, ATR_PERIOD);
      const rsiVal = rsi(st.c, RSI_PERIOD);
      const adxVal = adxValue(st.h, st.l, st.c, ADX_PERIOD, st.dxHistory);
      const vol = volatility(st.c, LOOKBACK);
      st.volHistory.push(vol);
      trim(st.volHistory, 60);
      const volAvg = st.volHistory.reduce((a, b) => a + b, 0) / st.volHistory.length;
      const chop = volAvg > 0 && vol > VOL_CHOP_MULT * volAvg;
      let signal = false;
      const enough = st.c.length >= 30;
      if (enough && !chop) {
        if (adxVal > ADX_TREND) {
          if (cp > es && ef > es && cp > prevClose) signal = true;
        } else if (adxVal <= ADX_RANGE) {
          if (rsiVal < RSI_LONG) signal = true;
        }
      }
      if (!signal) continue;
      let wb = MAX_WEIGHT_BPS;
      if (vol > 0) {
        let w = Math.round((VOL_TARGET / vol) * 10000);
        if (w < Number(MIN_WEIGHT_BPS)) w = Number(MIN_WEIGHT_BPS);
        if (w > Number(MAX_WEIGHT_BPS)) w = Number(MAX_WEIGHT_BPS);
        wb = BigInt(w);
      }
      const notional = (equity * wb) / 10000n;
      const room = state.weightRoom(sym);
      let capped = notional < room ? notional : room;
      if (capped > runningCash) capped = runningCash;
      if (capped < MIN_NOTIONAL) continue;
      orders.push({ side: 'buy', symbol: sym, notional_quote_units: capped.toString(), max_slippage_bps: SLIPPAGE_BPS });
      runningCash -= capped;
      runningOpen++;
    }
    for (const sym of toSell) {
      const p = positions.get(sym)!;
      orders.push({ side: 'sell', symbol: sym, qty: p.qty, max_slippage_bps: SLIPPAGE_BPS });
    }
    return orders;
  } catch (err) {
    console.error(`onBatch error: ${err}`);
    return [];
  }
}

function onDone(state: BarsState, done: Done): void {
  console.error(`done seq=${done.seq} reason=${done.reason} equity=${done.account.equity_quote_units} cash=${done.account.cash_quote_units} positions=${done.account.positions.length}`);
}

try {
  await runBars({ onHello, onBatch, onDone });
} catch (err) {
  console.error(`exit: ${err instanceof Error ? err.message : String(err)}`);
}
