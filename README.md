# Chess Review

A Stockfish game reviewer for Chess.com and Lichess, made to install on your phone. Link an account once and it grades every move, explains why each move was good or bad, and builds a coach report of your strengths, weaknesses and habits.

Everything runs in your browser: the engine runs on your device, games come from the public Chess.com and Lichess APIs, and your username and reviews are stored only on your device.

## Run locally

```
./serve.sh
```

## Third-party code (in `vendor/`)

- [Stockfish](https://stockfishchess.org/) 18 lite, WebAssembly build from [stockfish.js](https://github.com/nmrugg/stockfish.js) (npm `stockfish@18.0.8`). GPLv3, see `vendor/STOCKFISH-COPYING.txt`.
- [chessground](https://github.com/lichess-org/chessground) 9.2.1. GPLv3.
- [chess.js](https://github.com/jhlywa/chess.js) 1.4.0. BSD-2-Clause.

Because it bundles GPLv3 components, this project is released under the GPLv3 too.
