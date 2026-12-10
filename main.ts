// BTC Ledger bot v2: Donchian breakout rider with wide exits.
//
// What the leaderboard teaches (dev phase, practice window 1-4 Dec):
//   - The top of the board is 55 copies of one offline DP schedule
//     (score 1.4295, final 1.4372, 49 trades) — a step-indexed replay of the
//     practice window. It cannot transfer to the final window (11-14 Dec,
//     recorded after entries close), and reproducing its exact score would
//     be flagged identical_behaviour. It is practice theatre, not a bot.
//   - The best *causal* bots score 1.04-1.08 on practice with 1-9 trades:
//     one well-timed breakout buy, held through the move (e.g. rank 1000:
//     1 trade, final 1.0848, DD 1.81%). The practice window was flat for
//     two days, then all three alts rallied +9-12% vs BTC on day 3.
//   - Naive 1-candle momentum and its contrarian inverse both score ~0.62:
//     15-minute noise plus 0.6% round-trip fees destroys whipsawing bots.
//
// So this bot trades very rarely, only on a genuine multi-hour breakout,
// and then rides it with wide exits:
//   - ENTER long when the close breaks above its 48-candle (12h) high by a
//     margin, with the 12h return also clearly positive. A breakout, not a
//     threshold crossing on noise.
//   - EXIT only on a wide stop-loss: the close 5% under the fill price.
//     No fast exit and no trend-death exit (both tested, both hurt):
//     3-hour pullbacks inside a rally are noise, and exiting on them is
//     what bled the v1 trend bot (-2.5% across the two flat days).
//   - DRAWDOWN GUARD: a 4% book drawdown liquidates everything and blocks
//     new buys for 12h. Fires once per crossing, so a drawdown locked in
//     while sitting in cash cannot re-arm it and retire the bot.
//   - Otherwise sit in BTC. Cash scores 1.0 with no drawdown.
//
// Fully deterministic: every decision is a pure function of the candles seen
// so far. No clock, no randomness, no network, no file reads. All money math
// is exact BigInt mirroring the replay engine; signals use float log-prices
// only for comparisons.

const STEP_MS = 15 * 60_000;
const PBTC = 10n ** 12n;
const START = PBTC;
const QTY = 10n ** 12n;
const HOLD = { action: 'hold' } as const;

const value = (q: bigint, p: bigint): bigint => (q * p) / QTY;
const afterFee = (x: bigint): bigint => (x * 9970n) / 10000n;

const PARAMS = {
  breakN: 48, // breakout lookback, candles (12h)
  breakMargin: 0.002, // close must beat the N-candle high by this much
  slowThr: 0.005, // 12h log-return must also beat this to enter
  factorThr: 0, // 0 = off; else the mean 12h return across all 3 assets must beat this
  stopLoss: 0.05, // exit when close is 5% under the fill price
  trailUp: 0, // 0 = off; else, once up this much, a trailGap pullback from the peak exits
  trailGap: 0.015,
  exitSlow: -1, // exit when the 12h log-return falls below this (-1 = never)
  buyPct: 30, // % of total holdings per entry
  ddGuard: 0.04, // book drawdown that forces exit-all + cooldown
  cooldownSteps: 48, // steps (12h) with no new buys after the guard fires
};

interface Pending {
  side: 'buy' | 'sell';
  amount: bigint; // buy: spend pBTC; sell: quantity
  t: number;
}

interface AssetState {
  closes: number[]; // log close prices, oldest first
  qty: bigint;
  entry: bigint | null; // fill price of the open position, pBTC per unit
  entryLog: number; // log fill price
  peakLog: number; // highest log close since the fill (trailing stop)
  pending: Pending | null;
  latest: bigint;
}

const assets = new Map<string, AssetState>();
function stateOf(a: string): AssetState {
  let s = assets.get(a);
  if (s === undefined) {
    s = { closes: [], qty: 0n, entry: null, entryLog: 0, peakLog: -Infinity, pending: null, latest: 0n };
    assets.set(a, s);
  }
  return s;
}

let btc = START;
let t0: number | null = null;
let peak = START;
let cooldownUntil = -1;
let guardStep = -1;
let guardArmed = true;

function equity(): bigint {
  let e = btc;
  for (const s of assets.values()) if (s.qty > 0n) e += value(s.qty, s.latest);
  return e;
}

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const a = asset as string;
  const tt = t as number;
  const o = BigInt(open);
  const k = BigInt(close);
  if (t0 === null) t0 = tt;
  const step = Math.round((tt - t0) / STEP_MS);
  const s = stateOf(a);

  // Settle the order decided on this asset's previous line: it filled at this
  // candle's open when this is the very next step; a later candle means the
  // replay rejected it (no_candle) and nothing changed.
  if (s.pending !== null) {
    if (tt === s.pending.t + STEP_MS) {
      if (s.pending.side === 'buy') {
        const q = (afterFee(s.pending.amount) * QTY) / o;
        if (q > 0n) {
          btc -= s.pending.amount;
          s.qty += q;
          s.entry = o;
          s.entryLog = Math.log(Number(o) / 1e12);
          s.peakLog = s.entryLog;
        }
      } else {
        const gross = value(s.pending.amount, o);
        btc += afterFee(gross);
        s.qty -= s.pending.amount;
        if (s.qty === 0n) s.entry = null;
      }
    }
    s.pending = null;
  }

  s.latest = k;
  s.closes.push(Math.log(Number(k) / 1e12));
  if (s.closes.length > 200) s.closes.splice(0, s.closes.length - 200);

  // Bookkeeping: peak equity and the drawdown guard. A guard episode fires
  // ONCE per crossing of the threshold (guardArmed): it liquidates every
  // position on that step's lines and blocks new buys for the cooldown. While
  // the book sits in cash the drawdown cannot recover, so re-firing on the
  // same stuck drawdown would retire the bot forever; the guard re-arms only
  // once equity has climbed back to half the threshold below the peak.
  const e = equity();
  if (e > peak) peak = e;
  const drawdown = Number(peak - e) / Number(peak);
  if (drawdown >= PARAMS.ddGuard) {
    if (guardArmed) {
      guardArmed = false;
      cooldownUntil = step + PARAMS.cooldownSteps;
      guardStep = step;
    }
    if (step === guardStep && s.qty > 0n) {
      s.pending = { side: 'sell', amount: s.qty, t: tt };
      return { action: 'sell', pct: 100 };
    }
  } else if (drawdown < PARAMS.ddGuard / 2) {
    guardArmed = true;
  }

  const n = s.closes.length;
  const last = s.closes[n - 1]!;
  const rSlow = n > PARAMS.breakN ? last - s.closes[n - 1 - PARAMS.breakN]! : 0;
  // Highest close of the previous breakN candles (current close excluded).
  let highN = -Infinity;
  for (let i = Math.max(0, n - 1 - PARAMS.breakN); i < n - 1; i++) {
    if (s.closes[i]! > highN) highN = s.closes[i]!;
  }

  if (s.qty > 0n) {
    // Exits: the wide stop-loss (exitSlow and the trailing stop are
    // configured off: both were tested and hurt). Nothing else: pullbacks
    // inside a rally are not exits.
    if (last > s.peakLog) s.peakLog = last;
    const stopHit = s.entry !== null && k < (s.entry * BigInt(Math.round((1 - PARAMS.stopLoss) * 1e6))) / 1000000n;
    const trailHit =
      PARAMS.trailUp > 0 &&
      last > s.entryLog + Math.log(1 + PARAMS.trailUp) &&
      last < s.peakLog - Math.log(1 + PARAMS.trailGap);
    if (stopHit || rSlow < PARAMS.exitSlow || trailHit) {
      s.pending = { side: 'sell', amount: s.qty, t: tt };
      return { action: 'sell', pct: 100 };
    }
    return HOLD;
  }

  // Entries: a genuine breakout above the 12h high, with the 12h return
  // confirming (and, when factorThr is set, the cross-asset factor also
  // rising), never during cooldown.
  let factorOk = true;
  if (PARAMS.factorThr > 0) {
    let sum = 0;
    let cnt = 0;
    for (const o2 of assets.values()) {
      const m = o2.closes.length;
      if (m > PARAMS.breakN) {
        sum += o2.closes[m - 1]! - o2.closes[m - 1 - PARAMS.breakN]!;
        cnt++;
      }
    }
    factorOk = cnt > 0 && sum / cnt > PARAMS.factorThr;
  }
  if (
    step > cooldownUntil &&
    n > PARAMS.breakN &&
    last > highN + Math.log(1 + PARAMS.breakMargin) &&
    rSlow > PARAMS.slowThr &&
    factorOk
  ) {
    s.pending = { side: 'buy', amount: (e * BigInt(PARAMS.buyPct)) / 100n, t: tt };
    return { action: 'buy', pct: PARAMS.buyPct };
  }
  return HOLD;
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
