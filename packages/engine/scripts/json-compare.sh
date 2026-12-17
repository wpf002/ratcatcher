#!/bin/bash
# Compares Ratcatcher with clp-s (CLP 0.14.1's JSON compressor) on JSON-lines logs, inside one Linux container.
# Mounts: /repo (this repository, built), /data (the .log files), /dl (clp-core_0.14.1-1_arm64.deb).
# Arguments come in fours: file name in /data, clp-s timestamp key, field name, field value. Example:
#   docker run --rm -v "$PWD":/repo:ro -v ~/json:/data:ro -v ~/clp:/dl:ro node:22-bookworm-slim \
#     /repo/packages/engine/scripts/json-compare.sh postgresql.log timestamp error_severity ERROR
set -euo pipefail
dpkg -i /dl/clp-core_0.14.1-1_arm64.deb >/dev/null 2>&1
W=/work; mkdir -p $W
RAT="node /repo/packages/engine/dist/cli.js"
SAME="node /repo/packages/engine/scripts/json-same.mjs"
now() { date +%s.%N; }
since() { awk "BEGIN{printf \"%.3f\", $(now) - $1}"; }
printf "file|raw|gzip_bytes|gzip_s|clps_bytes|clps_s|clps_bytes_exact|clps_records_same|clps_hits|clps_find_s|rat_bytes|rat_s|rat_bytes_exact|rat_hits|rat_find_s|grep_hits\n"
while [ $# -ge 4 ]; do
  file=/data/$1; ts_key=$2; field=$3; value=$4; shift 4
  name=$(basename "$file" .log); raw=$(stat -c %s "$file")
  t=$(now); gzip -9 -c "$file" > $W/$name.gz; gz_s=$(since $t); gz_b=$(stat -c %s $W/$name.gz); rm $W/$name.gz
  rm -rf $W/clps-$name $W/clpsx-$name
  t=$(now); clp-s c --timestamp-key "$ts_key" $W/clps-$name "$file" >/dev/null 2>&1; clps_s=$(since $t)
  clps_b=$(du -sb $W/clps-$name | cut -f1)
  clp-s x --ordered $W/clps-$name $W/clpsx-$name >/dev/null 2>&1
  restored=$(find $W/clpsx-$name -type f | head -1)
  exact=no; cmp -s "$file" "$restored" && exact=yes
  same=$($SAME "$file" "$restored" || true)
  rm -rf $W/clpsx-$name
  t=$(now); clps_hits=$(clp-s s $W/clps-$name "$field: \"$value\"" | wc -l); clps_f=$(since $t)
  phrase="\"$field\":\"$value\""
  cp "$file" $W/$name.log
  t=$(now); $RAT pack --force $W/$name.log >/dev/null; rat_s=$(since $t)
  rm $W/$name.log; rat_b=$(stat -c %s $W/$name.log.rat)
  rat_exact=no; $RAT unpack $W/$name.log.rat -o - | cmp -s "$file" - && rat_exact=yes
  t=$(now); rat_hits=$($RAT find -c "$phrase" $W/$name.log.rat); rat_f=$(since $t)
  grep_hits=$(grep -cF -- "$phrase" "$file")
  printf "%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s\n" "$name" $raw $gz_b $gz_s $clps_b $clps_s $exact "$same" $clps_hits $clps_f $rat_b $rat_s $rat_exact "$rat_hits" $rat_f $grep_hits
done
