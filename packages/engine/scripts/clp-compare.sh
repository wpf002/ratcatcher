#!/bin/bash
# Compares Ratcatcher with CLP 0.14.1 on the LogHub files, both inside one Linux container.
# Mounts: /repo (this repository, built), /logs (LogHub .log files), /dl (clp-core_0.14.1-1_arm64.deb).
#   docker run --rm -v "$PWD":/repo:ro -v ~/loghub:/logs:ro -v ~/clp:/dl:ro node:22-bookworm-slim \
#     /repo/packages/engine/scripts/clp-compare.sh
set -euo pipefail
dpkg -i /dl/clp-core_0.14.1-1_arm64.deb >/dev/null 2>&1
W=/work; mkdir -p $W
now() { date +%s.%N; }
since() { echo "$(now) - $1" | bc -l; }
apt_bc() { command -v bc >/dev/null || { apt-get update -qq >/dev/null && apt-get install -y -qq bc >/dev/null; }; }
apt_bc
CLP_LEVEL=${CLP_LEVEL:-3}
printf "file|raw|gzip_bytes|gzip_s|clp_bytes|clp_s|clp_ok|clp_hits|clp_find_s|rat_bytes|rat_s|rat_ok|rat_hits|rat_find_s|grep_hits\n"
run() {
  local file=$1 phrase=$2 name; name=$(basename "$file" .log)
  local raw; raw=$(stat -c %s "$file")
  local t; t=$(now); gzip -9 -c "$file" > $W/$name.gz; local gz_s; gz_s=$(since $t); local gz_b; gz_b=$(stat -c %s $W/$name.gz)
  rm -rf $W/clp-$name $W/clpx-$name
  t=$(now); clp c --compression-level "$CLP_LEVEL" $W/clp-$name "$file" >/dev/null 2>&1; local clp_s; clp_s=$(since $t)
  local clp_b; clp_b=$(du -sb $W/clp-$name | cut -f1)
  clp x $W/clp-$name $W/clpx-$name >/dev/null 2>&1
  local clp_ok=no; cmp -s "$file" "$(find $W/clpx-$name -type f | head -1)" && clp_ok=yes
  t=$(now); local clp_hits; clp_hits=$(clg $W/clp-$name "*$phrase*" | grep -cF -- "$phrase"); local clp_f; clp_f=$(since $t)
  cp "$file" $W/$name.log
  t=$(now); node /repo/packages/engine/dist/cli.js pack --force $W/$name.log >/dev/null; local rat_s; rat_s=$(since $t)
  local rat_b; rat_b=$(stat -c %s $W/$name.log.rat)
  local rat_ok=no; node /repo/packages/engine/dist/cli.js unpack $W/$name.log.rat -o - | cmp -s "$file" - && rat_ok=yes
  t=$(now); local rat_hits; rat_hits=$(node /repo/packages/engine/dist/cli.js find -c "$phrase" $W/$name.log.rat); local rat_f; rat_f=$(since $t)
  local grep_hits; grep_hits=$(grep -cF -- "$phrase" "$file")
  rm -f $W/$name.log
  printf "%s|%s|%s|%.3f|%s|%.3f|%s|%s|%.3f|%s|%.3f|%s|%s|%.3f|%s\n" "$name" $raw $gz_b $gz_s $clp_b $clp_s $clp_ok $clp_hits $clp_f $rat_b $rat_s $rat_ok "$rat_hits" $rat_f $grep_hits
}
run /logs/SSH.log "POSSIBLE BREAK-IN ATTEMPT"
run /logs/HealthApp.log "onStandStepChanged"
run /logs/Zookeeper.log "Connection broken for id"
run /logs/openstack_normal2.log "Took 0.54 seconds"
run /logs/Apache.log "jk2_init() Found child"
