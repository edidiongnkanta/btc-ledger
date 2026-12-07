# BTC Ledger Trend Bot

A deterministic BTC Ledger bounty entry using fixed-point EMA momentum, next-open order tracking, and portfolio drawdown controls.

Bounty: [BTC Ledger](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

[![make.fun bounty](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/edidiongnkanta/btc-ledger/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/edidiongnkanta/btc-ledger/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

The strategy enters on positive trend/momentum, exits on trend reversal,
negative momentum, or a trailing stop, and reduces exposure after portfolio
drawdown. See [STRATEGY.md](STRATEGY.md) for the full rules.
