#!/bin/sh
# Start Chess review at http://localhost:8960 and open it.
cd "$(dirname "$0")" || exit 1
(sleep 1 && open http://localhost:8960) &
exec python3 -m http.server 8960 --bind 127.0.0.1
