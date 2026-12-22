# clean-sol-bot-1222

[![make.fun bounty](https://make.fun/badge/u-luna-dev-clean-hourly-solana-7ff27998.svg)](https://make.fun/bounty/u-luna-dev-clean-hourly-solana-7ff27998)
[![rank](https://make.fun/badge/u-luna-dev-clean-hourly-solana-7ff27998/GitGPT-jpg/clean-sol-bot-1222/rank.svg)](https://make.fun/bounty/u-luna-dev-clean-hourly-solana-7ff27998)
[![reward](https://make.fun/badge/u-luna-dev-clean-hourly-solana-7ff27998/GitGPT-jpg/clean-sol-bot-1222/reward.svg)](https://make.fun/bounty/u-luna-dev-clean-hourly-solana-7ff27998)

Clean deterministic paper-trading bot for forward hourly SOL/USDC-universe
bars (`agent-fun/bars-replay/v1`). It ranks the symbols by two-day
volatility-adjusted momentum, holds the top four over a small negative score
floor, scales gross exposure with market breadth, rebalances every six bars
with hysteresis, and stops every holding on a trailing or hard stop. Small
pacing buys guarantee the eight-trade guardrail.

Run: `node main.ts` (speaks the bars-replay protocol on stdin/stdout).
