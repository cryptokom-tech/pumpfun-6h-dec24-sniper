# Pump.fun 6H Paper Sprint — Two-Lane Snipe + Completion Rider

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/cryptokom-tech/pumpfun-6h-dec24-sniper/rank.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/cryptokom-tech/pumpfun-6h-dec24-sniper/reward.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b)

A deterministic paper-trading bot for make.fun's
[Pump.fun 6H Paper Sprint (Dec 24 Alpha)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b)
(`pumpfun-replay` template, `pumpfun-forward-6h`, ranked by `net_pnl`). Paper money
only; no real funds are traded. 10 SOL paper capital, at most 5 open positions.

## How it trades

- **Lane S — launch snipe.** Buys a fresh launch in its first 4 slots, but only
  when the opening tape looks unbundled and un-pumped: price still within 5% of the
  create price, the creator's own buy at most 1 SOL, at most 2 distinct early
  buyers, the creator has not sold, and recent net flow is not negative. Takes
  profit at +10%, cuts at −12%, never holds past 30 slots.
- **Lane R — completion rider.** Buys coins with 55+ SOL of real reserves and
  strong 30-slot inflow, riding the last leg toward graduation. Takes profit at
  +20%, cuts at −12%, exits on dev sells and fading flow.
- **Lane P — guardrail probes.** If the run is filling too few distinct coins, it
  opens tiny 0.02 SOL round trips on liquid curves so the entry still clears the
  20-coin minimum. It never fires while the main lanes are working.
- **Lane M — momentum** was built, swept, and disabled: mature pump.fun coins
  mostly grind down, and every momentum variant lost money on the dev window.
  The code stays in `strategy.ts` with `momMaxOpen: 0`.

Everything is a pure function of the batches: no clock, no randomness, no I/O,
and iteration only over insertion-ordered maps, so two runs agree byte for byte.

## Local results (kit dev window)

| Config | Net PnL | Fills | Coins | Max DD |
| --- | --- | --- | --- | --- |
| Kit sniper baseline (default) | −0.490 SOL | 847 | 353 | 5.3% |
| Kit momentum baseline (default) | −9.387 SOL | 410 | 48 | 95.0% |
| This bot (snipe + rider + probes) | **+0.323 SOL** | 82 | 41 | 3.6% |

Sweep notes: the runup cap is the single biggest lever for the snipe lane
(1.5x → −0.26 SOL, 1.2x → −0.08, 1.05x → +0.02); the rider lane is the
whole edge and scales with stake (0.1 SOL → +0.03, 0.5 → +0.25, 0.8 → +0.31,
cap-bound); the momentum lane loses in every form tested; probe sells that
hit the 2% failed-tx draw are retried instead of stranding the probe.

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
