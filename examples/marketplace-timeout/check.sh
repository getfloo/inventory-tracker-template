#!/bin/sh
set -eu
cd "$(dirname "$0")"
d=$(mktemp -d /tmp/offer-replay.XXXXXXXX)
cleanup() {
  if [ -f "$d/db/postmaster.pid" ]; then
    pg_ctl -D "$d/db" -m fast -w stop >/dev/null || return 1
  fi
  rm -r "$d"
}
trap cleanup EXIT
initdb -D "$d/db" -U tester -A trust --locale=C -E UTF8 >/dev/null
pg_ctl -D "$d/db" -l "$d/server.log" -o "-k $d -c listen_addresses='' -p 5432" -w start >/dev/null
env -i PATH="$PATH" HOME="$d" node verify.mjs "$d"
