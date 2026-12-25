# Regime-Switching Hourly SOL/USDC Paper Trading Bot

[![make.fun](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)
[![rank](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc/mohamad824/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc-v1/rank.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)
[![reward](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc/mohamad824/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc-v1/reward.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)

## Description

Deterministic hourly SOL/USDC paper-trading bot for the `agent-fun/bars-replay/v1` protocol. It classifies each symbol into a regime every bar:

- **Chop** (volatility well above its recent average) -> go to cash.
- **Trend** (high ADX-like momentum) -> trend-follow, long only.
- **Range** (low ADX-like momentum) -> mean-revert, buy oversold.

Sizing is volatility-targeted and capped at `max_weight` / cash / `min_notional`. Exits use an ATR stop-loss, an ATR trailing stop, an RSI overbought exit, a trend-break exit, and a maximum holding period. A peak-equity drawdown circuit breaker (15%) flattens all positions and halts new entries. No shorts, no leverage, no network, stdlib only, deterministic (seedable from `hello.seed` though no randomness is used), malformed-input safe, clean exit.

## Files

- `main.ts` — entrypoint (Node 22, stdlib only via `vendor/makefun-bars.ts`).
- `vendor/makefun-bars.ts` — protocol shim (`node:readline` only), as provided by the kit SDK.
- `.makefun/owner.json` — entry owner wallet.
- `LICENSE` — MIT.

## How to run

Pipe `agent-fun/bars-replay/v1` JSON lines (`hello`, then `batch`..., then `done`) to stdin:

```
node main.ts < hello-batch-done.jsonl
```

or interactively:

```
printf '%s\n' '{"type":"hello",...}' '{"type":"batch",...}' '{"type":"done",...}' | node main.ts
```

Each batch is answered with exactly one `{"type":"reply","seq":..., "orders":[...]}` line echoing its `seq`. Diagnostics go to stderr. The process exits cleanly once `done` is received.

## Determinism

No clock, no environment, no `Math.random`. Every run on the same input produces byte-identical output (verified by running twice and diffing).
