#!/usr/bin/env bash
# Installs Ubuntu packages in the workflows: bash .github/apt-install.sh <package>...
#
# The package server sometimes slows to a crawl: a download that normally takes 2 seconds has
# taken 14 minutes. apt only gives up when nothing arrives at all, so each try gets a time limit
# here. The next try opens new connections and keeps what was already downloaded.
set -euo pipefail

limited() {
  local seconds=$1 try; shift
  for try in 1 2 3; do
    if sudo timeout --kill-after=10 "$seconds" "$@"; then return 0; fi
    echo "::warning title=Slow or failed package download::Try $try of 3 failed or took over $seconds s: ${*:1:2}"
  done
  echo "::error title=Packages not downloaded::Gave up after 3 tries. The package server may be having trouble; run the job again later."
  return 1
}

limited 60 apt-get update
limited 90 apt-get install -y --download-only "$@"
# Everything is on disk now. No time limit: stopping an install halfway can break it.
sudo apt-get install -y --no-download "$@"
