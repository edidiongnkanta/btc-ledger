# Strategy

The bot maintains its own BTC balance, ETH/SOL/RAY quantities, latest closes,
close histories, and next-candle orders. All price and money calculations use
`BigInt`; quantities and prices use the harness's 10^-12 units. An order waits
for the next candle of its asset and fills at that candle's open. Every fill
pays a 0.3% fee. A buy only debits BTC if its post-fee quantity is nonzero.

## Indicators and entries

For each asset, fast and slow EMAs use spans 8 and 32. They are updated on
every close for that asset with fixed-point integer arithmetic. Momentum is the
16-candle return in basis points, compared as an integer.

A regular buy requires momentum above +120 bps and fast EMA at least 0.15%
above slow EMA. This threshold seeks an edge over the roughly 0.6% round-trip
fees, before next-open slippage. It also requires the asset's current position
value to be below 20% of total holdings. A buy order spends 25% of total
holdings, provided that BTC less already-reserved pending buys can cover it and
that positions at their latest closes plus all pending buy spends will remain
at or below 60% of equity. Pending buy spends remain in BTC/equity until they
fill. After a sell is decided, the asset cannot be bought during its next sixteen
candles unless momentum is above +250 bps.

## Exits and risk controls

The bot sells 100% of an asset when fast EMA falls below slow EMA, momentum is
below -60 bps, or its latest close is more than 5% below the highest close
recorded since the position was opened. The exit amount is derived from total
holdings and latest close, capped at the position size; the order fills at the
next open.

Equity is marked at each input candle's close, without fees, using the latest
available close for every held asset. The bot tracks its peak equity. A drop
of more than 6% from that peak triggers 100% exits for held assets on their
next respective candle and puts each asset into risk-off. An asset may resume
buying only after fast EMA is above slow EMA again on a later candle. The
drawdown guard does not repeatedly retrigger during the same drawdown episode.

## Guaranteed trade

The bot counts distinct candle timestamps. Once it reaches 248 steps with no
filled trade and no pending buy, it buys 20% of total holdings in the asset
with the highest currently available momentum, when that asset next appears.
This forced entry bypasses normal trend and sizing signals, but still requires
available BTC and respects risk-off.

## Objective

Final positions are force-sold at their latest close with the 0.3% fee. The
score is final BTC multiplied by one minus the worst equity drawdown, so both
preserving capital and growing BTC matter. Each normal fill incurs a 0.3% fee,
and decisions fill at the next candle's open rather than the observed close;
the momentum threshold and drawdown controls are intended to account for those
costs and execution risk.
