#!/usr/bin/env bash
# usage: bash scripts/gate.sh "<command>" "<expected token>"...
set -u
cmd="$1"; shift
out="$(bash -c "$cmd" 2>&1)"; code=$?
printf '%s\n' "$out" | tail -n 40
[ "$code" -eq 0 ] || { echo "GATE FAIL: exit $code"; exit 1; }
for s in "$@"; do
  # whole-token match: "pass 1" must not be satisfied by "pass 10"
  pat="(^|[^[:alnum:]_])$(printf '%s' "$s" | sed 's/[][\.*^$()+?{|]/\\&/g')([^[:alnum:]_]|$)"
  printf '%s' "$out" | grep -qE -- "$pat" || { echo "GATE FAIL: missing '$s'"; exit 1; }
done
echo "GATE PASS"
