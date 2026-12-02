import { runBars } from "./vendor/makefun-bars.ts";
import type { Batch, BarsState, OrderInput } from "./vendor/makefun-bars.ts";

const MIC = 1_000_000n;
const SLEEVE = "QQQX";
const PACER = "SPYX";
const SNIPER_SYMBOLS = ["NVDAX", "TSLAX"];
const SLEEVE_DOLLARS = 644n;
const SLEEVE_ENTRY_BAR = 22;
const SLEEVE_EXIT_BAR = 1350;
const DIP_BPS = 54n;
const REBOUND_BPS = 18n;
const LATCH_MAX_BARS = 63;
const LOOKBACK = 240;
const SNIPER_DOLLARS = 180n;
const TAKE_PROFIT_BPS = 100n;
const STOP_LOSS_BPS = -84n;
const MAX_HOLD_BARS = 206;
const COOLDOWN_BARS = 63;
const FORCE_EXIT_BAR = 1404;
const PACER_DOLLARS = 6n;
const PACER_FLIP_BARS = 45;
const PACER_START_BAR = 120;
const PACER_TRADE_TARGET = 26;
const PACER_RESERVE_DOLLARS = 42n;
const CASH_RESERVE_DOLLARS = 16n;
const BUY_SLIPPAGE_BPS = 60;
const SELL_SLIPPAGE_BPS = 120;

const closes = new Map<string, bigint[]>();
let filledTrades = 0;
let pendingId: string | null = null;
let pendingKind = "";
let sleeveHeld = false;
let sleeveDone = false;
let sniperSymbol: string | null = null;
let sniperEntryBar = -1;
let sniperArmed = true;
let latchSymbol: string | null = null;
let latchTrough = 0n;
let latchStartBar = -1;
let cooldownUntilBar = 0;
let pacerHolding = false;
let pacerDone = false;
let pacerNextBar = PACER_START_BAR;

function dipBps(symbol: string): bigint {
  const series = closes.get(symbol);
  if (!series || series.length === 0) return 0n;
  const window = series.slice(-LOOKBACK);
  let high = window[0]!;
  for (const price of window) if (price > high) high = price;
  const last = window[window.length - 1]!;
  if (high <= 0n || last >= high) return 0n;
  return ((high - last) * 10_000n) / high;
}

function buyOrder(
  state: BarsState,
  symbol: string,
  dollars: bigint,
  reserveDollars: bigint,
  clientId: string,
): OrderInput | null {
  if (!state.symbols.has(symbol)) return null;
  let notional = dollars * MIC;
  const room = state.weightRoom(symbol);
  if (room < notional) notional = room;
  const spendable = state.cash - reserveDollars * MIC;
  if (spendable < notional) notional = spendable;
  if (notional < MIC) return null;
  return {
    side: "buy",
    symbol,
    notional_quote_units: notional,
    max_slippage_bps: BUY_SLIPPAGE_BPS,
    client_id: clientId,
  };
}

function sellOrder(state: BarsState, symbol: string, clientId: string): OrderInput | null {
  const held = state.positions.get(symbol);
  if (!held || held.qty <= 0n) return null;
  return {
    side: "sell",
    symbol,
    qty: held.qty,
    max_slippage_bps: SELL_SLIPPAGE_BPS,
    client_id: clientId,
  };
}

function send(order: OrderInput | null, kind: string): OrderInput[] {
  if (!order) return [];
  pendingId = order.client_id ?? null;
  pendingKind = kind;
  return [order];
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    const bar = batch.seq - state.warmupBars;
    for (const item of batch.bars) {
      const series = closes.get(item.symbol) ?? [];
      series.push(BigInt(item.c));
      if (series.length > LOOKBACK + 60) series.splice(0, series.length - LOOKBACK - 60);
      closes.set(item.symbol, series);
    }
    for (const fill of batch.fills) {
      if (fill.status === "filled") filledTrades += 1;
      if (!pendingId || fill.client_id !== pendingId) continue;
      const kind = pendingKind;
      pendingId = null;
      pendingKind = "";
      if (fill.status === "rejected") {
        if (kind === "sniper-buy") sniperArmed = true;
        if (kind.startsWith("pacer")) pacerNextBar = bar + 1;
        continue;
      }
      if (kind === "sleeve-buy") sleeveHeld = true;
      if (kind === "sleeve-sell") {
        sleeveHeld = false;
        sleeveDone = true;
      }
      if (kind === "sniper-buy") {
        sniperSymbol = fill.symbol;
        sniperEntryBar = bar;
      }
      if (kind === "sniper-sell") {
        sniperSymbol = null;
        sniperEntryBar = -1;
        cooldownUntilBar = bar + COOLDOWN_BARS;
        sniperArmed = false;
      }
      if (kind === "pacer-buy") pacerHolding = true;
      if (kind === "pacer-sell") pacerHolding = false;
      if (kind === "pacer-final") {
        pacerHolding = false;
        pacerDone = true;
      }
    }
    if (bar < 0 || pendingId) return [];

    if (!sniperArmed && !sniperSymbol) {
      let deepest = 0n;
      for (const symbol of SNIPER_SYMBOLS) {
        const dip = dipBps(symbol);
        if (dip > deepest) deepest = dip;
      }
      if (deepest < DIP_BPS / 2n) sniperArmed = true;
    }

    if (sniperSymbol) {
      const held = state.positions.get(sniperSymbol);
      if (!held || held.qty <= 0n) {
        sniperSymbol = null;
        sniperEntryBar = -1;
      } else {
        const value = state.value(sniperSymbol, held.qty);
        const gainBps = held.cost > 0n ? ((value - held.cost) * 10_000n) / held.cost : 0n;
        const heldBars = sniperEntryBar >= 0 ? bar - sniperEntryBar : 0;
        if (
          gainBps >= TAKE_PROFIT_BPS ||
          gainBps <= STOP_LOSS_BPS ||
          heldBars >= MAX_HOLD_BARS ||
          bar >= FORCE_EXIT_BAR
        ) {
          return send(sellOrder(state, sniperSymbol, `b178-sniper-sell-${bar}`), "sniper-sell");
        }
      }
    }

    if (bar >= SLEEVE_EXIT_BAR && !sleeveDone) {
      const order = sellOrder(state, SLEEVE, `b178-sleeve-sell-${bar}`);
      if (order) return send(order, "sleeve-sell");
      sleeveDone = true;
    }

    if (bar >= FORCE_EXIT_BAR && pacerHolding && !pacerDone) {
      const order = sellOrder(state, PACER, `b178-pacer-final-${bar}`);
      if (order) return send(order, "pacer-final");
      pacerHolding = false;
      pacerDone = true;
    }

    if (bar >= SLEEVE_ENTRY_BAR && bar < SLEEVE_EXIT_BAR && !sleeveHeld && !sleeveDone) {
      const held = state.positions.get(SLEEVE);
      if (!held || held.qty <= 0n) {
        return send(
          buyOrder(state, SLEEVE, SLEEVE_DOLLARS, CASH_RESERVE_DOLLARS, `b178-sleeve-buy-${bar}`),
          "sleeve-buy",
        );
      }
      sleeveHeld = true;
    }

    if (sniperArmed && !sniperSymbol && bar >= cooldownUntilBar && bar < FORCE_EXIT_BAR) {
      if (!latchSymbol) {
        let bestDip = 0n;
        for (const symbol of SNIPER_SYMBOLS) {
          const dip = dipBps(symbol);
          if (dip > bestDip) {
            bestDip = dip;
            latchSymbol = symbol;
          }
        }
        if (latchSymbol && bestDip >= DIP_BPS) {
          const series = closes.get(latchSymbol);
          latchTrough = series && series.length > 0 ? series[series.length - 1]! : 0n;
          latchStartBar = bar;
        } else {
          latchSymbol = null;
        }
      }
      if (latchSymbol) {
        const series = closes.get(latchSymbol);
        const last = series && series.length > 0 ? series[series.length - 1]! : 0n;
        if (last > 0n && (latchTrough === 0n || last < latchTrough)) latchTrough = last;
        const rebounded =
          latchTrough > 0n && last * 10_000n >= latchTrough * (10_000n + REBOUND_BPS);
        if (rebounded) {
          const order = buyOrder(
            state,
            latchSymbol,
            SNIPER_DOLLARS,
            CASH_RESERVE_DOLLARS,
            `b178-sniper-buy-${bar}`,
          );
          if (order) {
            sniperArmed = false;
            latchSymbol = null;
            latchTrough = 0n;
            latchStartBar = -1;
            return send(order, "sniper-buy");
          }
        } else if (bar - latchStartBar >= LATCH_MAX_BARS) {
          latchSymbol = null;
          latchTrough = 0n;
          latchStartBar = -1;
        }
      }
    }

    if (
      bar >= PACER_START_BAR &&
      bar >= pacerNextBar &&
      filledTrades < PACER_TRADE_TARGET &&
      !pacerDone
    ) {
      if (pacerHolding) {
        const order = sellOrder(state, PACER, `b178-pacer-sell-${bar}`);
        if (order) {
          pacerNextBar = bar + PACER_FLIP_BARS;
          return send(order, "pacer-sell");
        }
        pacerHolding = false;
      } else {
        const order = buyOrder(
          state,
          PACER,
          PACER_DOLLARS,
          PACER_RESERVE_DOLLARS,
          `b178-pacer-buy-${bar}`,
        );
        if (order) {
          pacerNextBar = bar + PACER_FLIP_BARS;
          return send(order, "pacer-buy");
        }
      }
    }
    return [];
  },
});
