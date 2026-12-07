type Asset = "ETH" | "SOL" | "RAY";
type Action = { action: "hold" } | { action: "buy" | "sell"; pct: number };

type Candle = {
  asset: Asset;
  t: number;
  open: bigint;
  high: bigint;
  low: bigint;
  close: bigint;
  volume: bigint;
};

type PendingOrder = {
  asset: Asset;
  action: "buy" | "sell";
  pct: number;
  spend?: bigint;
  amount?: bigint;
};

type AssetState = {
  quantity: bigint;
  closes: bigint[];
  fastEma: bigint | null;
  slowEma: bigint | null;
  momentumBps: bigint | null;
  latestClose: bigint | null;
  highestCloseSinceOpen: bigint | null;
  riskOff: boolean;
  riskOffSinceStep: number;
  guardSell: boolean;
  reentryCooldownUntilCandle: number;
};

const ASSETS: Asset[] = ["ETH", "SOL", "RAY"];
// Asset quantities, BTC balances, and prices use 10^-12 units in the harness.
const SCALE = 1_000_000_000_000n;
const EMA_SCALE = 1_000_000n;
const INITIAL_BTC = SCALE;
const FEE_NUMERATOR = 9_970n;
const FEE_DENOMINATOR = 10_000n;
const HOLD: Action = { action: "hold" };

const states: Record<Asset, AssetState> = {
  ETH: {
    quantity: 0n, closes: [], fastEma: null, slowEma: null,
    momentumBps: null, latestClose: null, highestCloseSinceOpen: null,
    riskOff: false, riskOffSinceStep: 0, guardSell: false,
    reentryCooldownUntilCandle: 0,
  },
  SOL: {
    quantity: 0n, closes: [], fastEma: null, slowEma: null,
    momentumBps: null, latestClose: null, highestCloseSinceOpen: null,
    riskOff: false, riskOffSinceStep: 0, guardSell: false,
    reentryCooldownUntilCandle: 0,
  },
  RAY: {
    quantity: 0n, closes: [], fastEma: null, slowEma: null,
    momentumBps: null, latestClose: null, highestCloseSinceOpen: null,
    riskOff: false, riskOffSinceStep: 0, guardSell: false,
    reentryCooldownUntilCandle: 0,
  },
};

let btcBalance = INITIAL_BTC;
let pendingOrders: PendingOrder[] = [];
let filledTradeCount = 0;
let distinctSteps = 0;
const seenTimestamps = new Set<number>();
let equityPeak = INITIAL_BTC;
let guardEpisodeActive = false;

function parseCandle(line: string): Candle | null {
  // Invalid or unsupported lines do not mutate the ledger and are answered with hold.
  try {
    const value: unknown = JSON.parse(line);
    if (typeof value !== "object" || value === null) return null;
    const row = value as Record<string, unknown>;
    if (
      (row.asset !== "ETH" && row.asset !== "SOL" && row.asset !== "RAY") ||
      typeof row.t !== "number" ||
      !Number.isSafeInteger(row.t)
    ) return null;

    const parseInteger = (item: unknown): bigint | null => {
      if (typeof item !== "string" || !/^\d+$/.test(item)) return null;
      try {
        return BigInt(item);
      } catch {
        return null;
      }
    };

    const open = parseInteger(row.open);
    const high = parseInteger(row.high);
    const low = parseInteger(row.low);
    const close = parseInteger(row.close);
    const volume = parseInteger(row.volume);
    if (
      open === null || high === null || low === null || close === null ||
      volume === null || open <= 0n || close <= 0n
    ) return null;

    return { asset: row.asset, t: row.t, open, high, low, close, volume };
  } catch {
    return null;
  }
}

function value(quantity: bigint, price: bigint): bigint {
  // Harness mark-to-market value: floor(quantity * price / 10^12).
  return quantity * price / SCALE;
}

function currentEquity(): bigint {
  let equity = btcBalance;
  for (const asset of ASSETS) {
    const state = states[asset];
    if (state.latestClose !== null) {
      equity += value(state.quantity, state.latestClose);
    }
  }
  return equity;
}

function investedValue(): bigint {
  let invested = 0n;
  for (const asset of ASSETS) {
    const state = states[asset];
    if (state.latestClose !== null) {
      invested += value(state.quantity, state.latestClose);
    }
  }
  for (const order of pendingOrders) {
    if (order.action === "buy" && order.spend !== undefined) invested += order.spend;
  }
  return invested;
}

function reservedBuySpends(): bigint {
  let reserved = 0n;
  for (const order of pendingOrders) {
    if (order.action === "buy" && order.spend !== undefined) reserved += order.spend;
  }
  return reserved;
}

function hasPendingFor(asset: Asset): boolean {
  return pendingOrders.some((order) => order.asset === asset);
}

function hasPendingBuy(): boolean {
  return pendingOrders.some((order) => order.action === "buy");
}

function updateIndicators(state: AssetState, close: bigint): void {
  // Fixed-point EMA recurrence for spans 8 and 32; momentum uses the close 16 candles back.
  const previousFast = state.fastEma;
  const previousSlow = state.slowEma;
  state.fastEma = previousFast === null
    ? close * EMA_SCALE
    : (close * EMA_SCALE * 2n + previousFast * 7n) / 9n;
  state.slowEma = previousSlow === null
    ? close * EMA_SCALE
    : (close * EMA_SCALE * 2n + previousSlow * 31n) / 33n;

  if (state.closes.length >= 16) {
    const close16CandlesAgo = state.closes[state.closes.length - 16];
    state.momentumBps = (close - close16CandlesAgo) * 10_000n / close16CandlesAgo;
  } else {
    state.momentumBps = null;
  }
  state.closes.push(close);
}

function submitSell(asset: Asset, equity: bigint): Action {
  const state = states[asset];
  if (state.quantity <= 0n || state.latestClose === null || hasPendingFor(asset)) return HOLD;
  // A 100% sale sizes against total equity at the latest close, capped at the position.
  const spendValue = equity;
  let amount = spendValue * SCALE / state.latestClose;
  if (amount >= state.quantity) amount = state.quantity;
  if (amount <= 0n) return HOLD;
  pendingOrders.push({ asset, action: "sell", pct: 100, amount });
  state.reentryCooldownUntilCandle = state.closes.length + 16;
  state.guardSell = false;
  return { action: "sell", pct: 100 };
}

function fillOrdersFor(candle: Candle): void {
  const stillPending: PendingOrder[] = [];
  // Only this asset's next candle fills its orders, in original decision order.
  for (const order of pendingOrders) {
    if (order.asset !== candle.asset) {
      stillPending.push(order);
      continue;
    }
    const state = states[order.asset];
    if (order.action === "buy" && order.spend !== undefined) {
      // Charge the 0.3% fee before converting spend to units; debit BTC only for nonzero fills.
      const afterFee = order.spend * FEE_NUMERATOR / FEE_DENOMINATOR;
      const quantity = afterFee * SCALE / candle.open;
      if (quantity > 0n && order.spend <= btcBalance) {
        const wasFlat = state.quantity === 0n;
        btcBalance -= order.spend;
        state.quantity += quantity;
        if (wasFlat) state.highestCloseSinceOpen = null;
        if (state.riskOff) state.guardSell = true;
        filledTradeCount += 1;
      }
    } else if (order.action === "sell" && order.amount !== undefined) {
      const amount = order.amount < state.quantity ? order.amount : state.quantity;
      if (amount > 0n) {
        // Sell proceeds are valued at this candle's open and reduced by the same fill fee.
        const grossProceeds = value(amount, candle.open);
        btcBalance += grossProceeds * FEE_NUMERATOR / FEE_DENOMINATOR;
        state.quantity -= amount;
        if (state.quantity === 0n) {
          state.highestCloseSinceOpen = null;
          state.guardSell = false;
        }
        filledTradeCount += 1;
      }
    }
  }
  pendingOrders = stillPending;
}

function queueBuy(asset: Asset, pct: number, equity: bigint): Action {
  // Buy spends remain in BTC until fill, but pending spends reserve available BTC.
  const spend = equity * BigInt(pct) / 100n;
  const available = btcBalance - reservedBuySpends();
  if (spend <= 0n || spend > available || hasPendingFor(asset)) return HOLD;
  pendingOrders.push({ asset, action: "buy", pct, spend });
  return { action: "buy", pct };
}

function chooseAction(candle: Candle, equity: bigint, guardTriggered: boolean): Action {
  const asset = candle.asset;
  const state = states[asset];
  const bullish = state.fastEma !== null && state.slowEma !== null &&
    state.fastEma > state.slowEma;

  if (guardTriggered) {
    for (const heldAsset of ASSETS) {
      const heldState = states[heldAsset];
      heldState.riskOff = true;
      heldState.riskOffSinceStep = distinctSteps;
      heldState.guardSell = heldState.quantity > 0n;
    }
  }

  if (
    state.riskOff &&
    distinctSteps > state.riskOffSinceStep &&
    bullish
  ) {
    state.riskOff = false;
  }

  // Guard, trend, momentum, and trailing exits all issue pct-100 sell orders.
  if (state.quantity > 0n && state.guardSell) {
    const exit = submitSell(asset, equity);
    if (exit.action === "sell") return exit;
  }

  if (state.quantity > 0n && !hasPendingFor(asset)) {
    const bearish = state.fastEma !== null && state.slowEma !== null &&
      state.fastEma < state.slowEma;
    const momentumExit = state.momentumBps !== null && state.momentumBps < -60n;
    const trailingExit = state.highestCloseSinceOpen !== null &&
      candle.close * 100n < state.highestCloseSinceOpen * 95n;
    if (bearish || momentumExit || trailingExit) {
      return submitSell(asset, equity);
    }
  }

  if (distinctSteps >= 248 && filledTradeCount === 0 && !hasPendingBuy()) {
    // At the safety threshold, force a 20% entry in the best currently-known momentum asset.
    let bestAsset: Asset | null = null;
    let bestMomentum: bigint | null = null;
    for (const candidate of ASSETS) {
      const momentum = states[candidate].momentumBps;
      if (momentum !== null && (bestMomentum === null || momentum > bestMomentum)) {
        bestAsset = candidate;
        bestMomentum = momentum;
      }
    }
    if (bestAsset === asset && !state.riskOff) {
      return queueBuy(asset, 20, equity);
    }
  }

  if (
    state.riskOff ||
    value(state.quantity, candle.close) * 100n >= equity * 20n ||
    !bullish ||
    state.momentumBps === null ||
    state.momentumBps <= 120n ||
    state.fastEma === null ||
    state.slowEma === null ||
    (state.fastEma - state.slowEma) * 10_000n < state.slowEma * 15n ||
    (
      state.closes.length <= state.reentryCooldownUntilCandle &&
      state.momentumBps <= 250n
    ) ||
    hasPendingFor(asset)
  ) return HOLD;

  // Normal entries use 25% of equity and cap total marked positions plus reserved buys at 60%.
  const spend = equity * 25n / 100n;
  if (investedValue() + spend > equity * 60n / 100n) return HOLD;
  return queueBuy(asset, 25, equity);
}

function processLine(line: string): Action {
  const candle = parseCandle(line);
  if (candle === null) return HOLD;

  if (!seenTimestamps.has(candle.t)) {
    seenTimestamps.add(candle.t);
    distinctSteps += 1;
  }

  // Orders stay pending until this asset's next candle opens; buys only debit BTC if they fill.
  fillOrdersFor(candle);

  const state = states[candle.asset];
  state.latestClose = candle.close;
  updateIndicators(state, candle.close);
  if (state.quantity > 0n) {
    state.highestCloseSinceOpen = state.highestCloseSinceOpen === null
      ? candle.close
      : (candle.close > state.highestCloseSinceOpen
        ? candle.close
        : state.highestCloseSinceOpen);
  }

  // Equity uses every held position's latest close, with no fee, just like the harness.
  const equity = currentEquity();
  if (equity > equityPeak) equityPeak = equity;
  const drawdownExceeded = equity * 100n < equityPeak * 94n;
  const guardTriggered = drawdownExceeded && !guardEpisodeActive;
  if (guardTriggered) guardEpisodeActive = true;
  else if (!drawdownExceeded) guardEpisodeActive = false;

  return chooseAction(candle, equity, guardTriggered);
}

function writeDecision(line: string): void {
  process.stdout.write(`${JSON.stringify(processLine(line))}\n`);
}

async function run(): Promise<void> {
  process.stdin.setEncoding("utf8");
  let buffer = "";
  for await (const chunk of process.stdin) {
    buffer += chunk;
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      writeDecision(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
    }
  }
  if (buffer.length > 0) writeDecision(buffer);
}

run();
