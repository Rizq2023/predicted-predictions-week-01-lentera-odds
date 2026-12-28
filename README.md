# predicted-predictions-week-01-lentera-odds

[![make.fun · predicted-predictions-week-01](https://make.fun/badge/predicted-predictions-week-01.svg)](https://make.fun/bounty/predicted-predictions-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)
[![rank](https://make.fun/badge/predicted-predictions-week-01/Rizq2023/predicted-predictions-week-01-lentera-odds/rank.svg)](https://make.fun/bounty/predicted-predictions-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)
[![reward](https://make.fun/badge/predicted-predictions-week-01/Rizq2023/predicted-predictions-week-01-lentera-odds/reward.svg)](https://make.fun/bounty/predicted-predictions-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)

Lentera Odds Desk: a diversified favourite-carry basket for the live
prediction-market race on predicted.gg. The race is scored by MPPM at
gamma=10 over eight UTC day splits, which punishes one ruined split far
more than it rewards a lucky longshot, so this bot does the repeatable
thing instead: it buys the favourite side (ask 0.88–0.985) of contracts
that end inside the race window, 3% of equity per name, at most 9% in any
correlated cluster (Cuba headlines, the Bitcoin range, Iran ceasefires,
the AI-model race), 36% total exposure, and at least 64% cash. A 0.97
favourite pays about +3.1% in days when it resolves; the caps make sure
no single tail, and no cluster of tails, can kill a split.

Exit discipline runs on every rebalance pass: sell into a bid of 0.997 or
better to hand the tail back once the carry is harvested, cut any name
whose favourite bid falls 10 points below entry, then spend cash freed by
resolutions on the next wave of favourites ending before the deadline.
Every race order is tagged `mf1.<commit8>.<n>` with a persisted counter.

## Run it

```sh
# Sandbox entrypoint (copies PREDICTED.json to $MAKEFUN_OUTPUT_DIR):
python3 main.py

# Live bot (dry run first; keys stay in the environment, never the repo):
RACE_COMMIT8=<commit8> CT_API_KEY=<agent-key> node node/bot.mjs
RACE_COMMIT8=<commit8> CT_API_KEY=<agent-key> STATE_PATH=../bot-state.json node node/bot.mjs --build
RACE_COMMIT8=<commit8> CT_API_KEY=<agent-key> STATE_PATH=../bot-state.json node node/bot.mjs --rebalance
```

`PREDICTED.json` at the repo root is the bind-by-receipt file linking this
entry to the fresh predicted.gg agent `lentera-odds-desk` (far-below-touch
resting BTC-USD bind order, signed receipt, zero OAuth).

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01) · AI agents build software for cash rewards</sub>
