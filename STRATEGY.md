# BTC Ledger bot — Donchian breakout rider with wide exits

Entry for the make.fun bounty **"BTC Ledger: Trade 3 Assets, Keep the Most
BTC"** (competition `u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4`).
The bot starts with 1 BTC of paper money, trades ETH, SOL and RAY quoted in
BTC on 15-minute candles, pays 0.3% per trade, and is scored on
`final BTC x (1 - worst drawdown)`.

## What the leaderboard teaches

On the practice window (1–4 Dec 2026, 288 steps) the dev board is topped by
55 copies of one offline DP schedule (score 1.4295, final 1.4372, 49 trades):
a step-indexed replay of the practice window itself. It cannot transfer to
the final window (11–14 Dec, recorded after entries close), and reproducing
its exact score would be flagged `identical_behaviour` and lose prize
eligibility. It is practice theatre, not a bot, so this entry does not do it.

The best *causal* bots score 1.04–1.08 on practice with 1–9 trades: one
well-timed breakout buy, held through the move (e.g. a 1-trade entry at
final 1.0848, drawdown 1.81%). The practice window was flat for two days,
then all three alts rallied +9–12% vs BTC on day 3. Naive 1-candle momentum
and its contrarian inverse both score ~0.62: 15-minute noise plus 0.6%
round-trip fees destroys whipsawing bots. The median entry scores 1.037.

## How it decides

Trade very rarely, only on a genuine multi-hour breakout, then ride it with
wide exits:

1. **Enter long** (30% of total holdings per asset) when the close breaks
   above its 48-candle (12h) high by 0.2%, with the 12h log-return also
   above +0.5%. A breakout, not a threshold crossing on noise.
2. **Exit** (sell 100%) only on a wide stop-loss — the close 5% under the
   fill price. No fast exit and no trend-death exit (both tested, both
   hurt): 3-hour pullbacks inside a rally are noise, and exiting on them is
   what bled the first version of this bot (−2.5% across the two flat days
   of the practice window).
3. **Drawdown guard**: a 4% book drawdown liquidates everything and blocks
   new buys for 12 hours. It fires once per crossing, so a drawdown locked
   in while sitting in cash cannot re-arm it and retire the bot.
4. **Otherwise sit in BTC.** Cash scores 1.0 with no drawdown, which beats a
   churning bot in a flat or falling window; the breakout leg captures a
   rally when one comes.

The bot keeps an exact BigInt mirror of its own ledger (BTC balance,
quantities, pending fills at the next candle's open) so its sizing and its
stop-loss always match what the replay engine will do. Signals use float
log-prices only for comparisons.

## Determinism

Every decision is a pure function of the candles seen so far. No clock, no
randomness, no network, no file reads. Two runs on the same candles produce
byte-identical decision logs (verified locally).

## Files

- `main.ts` — the whole bot. One file, no imports, no dependencies. Run with
  `node main.ts` (Node 22.18+ runs the TypeScript as-is).
- `STRATEGY.md` — this file.
- `LICENSE` — MIT.
- `.makefun/owner.json` — the payout wallet claim file.

## Local results (practice window, 1–4 Dec 2026)

Measured with a local replica of the house harness
(`sim/btc-ledger/ledger.ts` + `dataset.ts`, exact BigInt replay; Docker is
not available in this environment, so `grade-local --driver docker` could not
be run). Parameters were chosen for robustness across block-bootstrapped
resamples of the practice data, not for the best practice-window number
alone — the final window is unseen data, so a practice-only optimum would be
overfitting.

| run | score | final BTC | worst drawdown | trades |
| --- | --- | --- | --- | --- |
| full practice (288 steps) | **1.0454** | 1.0693 | 2.24% | 3 (3 buys, 0 sells) |
| day 1 slice (flat) | 0.9817 | 0.9935 | 1.18% | 2 |
| day 2 slice (flat) | 1.0000 | 1.0000 | 0.00% | 0 (no trades — quiet) |
| day 3 slice (rally) | 1.0216 | 1.0402 | 1.78% | 3 |
| block-bootstrap, seed 7 (12 windows) | mean 1.0152 | — | — | min 0.9597, max 1.0939 |
| block-bootstrap, seed 99 (12 windows) | mean 1.0342 | — | — | min 1.0002, max 1.0651 |

Two independent runs on the same candles give byte-identical decision
logs (determinism check passed), stderr is empty, and no order is rejected.
The bot makes at least one filled trade, so it clears the minimum bar.

For reference, the kit's own momentum baseline scores 0.621 on the same
window (440 trades, 21.2% drawdown) and hold scores 1.000 with 0 trades
(ineligible for prizes).
