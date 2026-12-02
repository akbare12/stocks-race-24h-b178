# stocks-race-24h-b178

[![make.fun](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400) [![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/akbare12/stocks-race-24h-b178/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400) [![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/akbare12/stocks-race-24h-b178/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)

Deterministic sniper bot for the stocks 24h race. A QQQX sleeve is held
from bar 22 to bar 1350, a dip sniper watches NVDAX and TSLAX against a
240-bar high with a latched rebound confirmation, and a small SPYX pacer
flips on a fixed cadence. All orders
are sized in BigInt quote units, capped by weight room and a cash reserve,
and every sell closes the full held quantity.
