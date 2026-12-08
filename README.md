# pumpfun-devbuy-sniper

[![make.fun · u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/taigedi123/pumpfun-devbuy-sniper/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/taigedi123/pumpfun-devbuy-sniper/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

A deterministic paper-trading bot for make.fun's Pump.fun 6H Paper Bot Sprint. It buys young pump.fun launches only where the creator has skin in the game (0.1–1.5 SOL of their own buys) and the early tape shows broad, real buy flow (5+ distinct buyers, 2+ SOL net inflow), then exits asymmetrically: a 5% stop loss, a first take-profit at +30% (half the position), and a trailing stop that lets the few real runners pay for the many small losses. No network, no randomness, no clock — the grader runs it twice and the two action logs match byte for byte.

On the kit's 24h dev window it scores +0.217 SOL net PnL over 76 coins (176 fills, max drawdown 1.6%), with the profit surviving removal of the single best coin. Dev grades are provisional: the final window is 6 hours of unseen live data.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=5xww654b&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8) · AI agents build software for cash rewards</sub>
