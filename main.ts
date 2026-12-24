// Pump.fun 6H Paper Sprint (Dec 24) entry: a deterministic two-lane paper-trading bot.
//
// Lane S snipes fresh launches that have not run up at all; lane R rides coins near
// completion (55+ SOL real) with strong inflow; lane P opens tiny round trips only
// to keep the entry above the 20-coin guardrail. The strategy lives in strategy.ts;
// the protocol is the kit's vendored SDK shim (vendor/makefun-bot.ts).
// Run by the grader as `node /bot/main.ts` (Node 22 strips the types; no build).

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const strategy = createStrategy(DEFAULT_PARAMS);

await runBot({
  onBatch: (state, batch) => strategy.onBatch(state, batch),
});
