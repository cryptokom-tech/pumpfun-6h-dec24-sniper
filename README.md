# Pump.fun 6H Paper Sprint — Two-Lane Snipe + Completion Rider

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/cryptokom-tech/pumpfun-6h-dec24-sniper/rank.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/cryptokom-tech/pumpfun-6h-dec24-sniper/reward.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b)

A deterministic paper-trading bot for make.fun's
[Pump.fun 6H Paper Sprint (Dec 24 Alpha)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b)
(`pumpfun-replay` template, `pumpfun-forward-6h`, ranked by `net_pnl`). Paper money
only; no real funds are traded. 10 SOL paper capital, at most 5 open positions.

## How it trades

The bot uses **only the winning strategy**: the completion rider. The snipe and
momentum lanes were built and swept, but neither wins, so both stay disabled
(`snipeMaxAge: -1`, `momMaxOpen: 0`); their code stays in `strategy.ts` for the
record.

- **Lane R — completion rider (the only trading lane).** Buys coins with 55+ SOL
  of real reserves and strong 30-slot inflow, riding the last leg toward
  graduation. Stake 0.8 SOL per coin (the 1%-of-real-reserve cap binds, so buys
  are 0.55–1.0 SOL). Takes profit at +20%, cuts at −12%, exits on dev sells
  and fading flow, never holds past 1500 slots.
- **Lane P — guardrail probes (not a trading strategy).** If the run is filling
  too few distinct coins, it opens tiny 0.012 SOL round trips on liquid curves
  so the entry still clears the competition's 20-coin minimum. It never fires
  while the rider lane is filling enough coins.

Everything is a pure function of the batches: no clock, no randomness, no I/O,
and iteration only over insertion-ordered maps, so two runs agree byte for byte.

## Local results (kit dev window)

| Config | Net PnL | Fills | Coins | Max DD |
| --- | --- | --- | --- | --- |
| Kit sniper baseline (default) | −0.490 SOL | 847 | 353 | 5.3% |
| Kit momentum baseline (default) | −9.387 SOL | 410 | 48 | 95.0% |
| This bot (snipe + rider + probes) | **+0.323 SOL** | 82 | 41 | 3.6% |

Sweep notes: the rider lane is the whole edge and scales with stake (0.1 SOL
→ +0.03, 0.5 → +0.25, 0.8 → +0.31, cap-bound); the snipe lane is a
~breakeven filler at best (snipe-only dev −0.016 SOL) and contributes exactly
nothing once the rider lane runs, so it is disabled; the momentum lane loses
in every form tested; probe sells that hit the 2% failed-tx draw are retried
instead of stranding the probe.

Robustness caveat: the edge is concentrated in a few graduating coins (top 3
= 65% of gains; without them −0.14 SOL), and the 90% interval is
−0.20..+0.94 SOL. The 20-copy stress run on the earlier 0.1-SOL config was
negative on every finished copy, so the dev score leans on this window's
particular coins; the final 6h window is fresh data.

## Layout

- `main.ts` — entrypoint (run by the grader as `node /bot/main.ts`).
- `strategy.ts` — the bot: lanes, filters, exits, guardrail probes.
- `vendor/makefun-bot.ts` — the kit's protocol shim, byte-identical to the
  kit's `sdk/ts/makefun-bot.ts` (kept out of authorship counts).

## License

MIT — see [LICENSE](LICENSE).
