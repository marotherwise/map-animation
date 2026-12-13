#!/usr/bin/env bash
# usage: contact-sheet.sh out.png in1.png in2.png ...  (scales each to 432 px wide, side by side)
out=$1; shift
args=(); filt=""; i=0
for f in "$@"; do args+=(-i "$f"); filt+="[$i]scale=432:-1[s$i];"; i=$((i+1)); done
ins=""; for ((k=0;k<i;k++)); do ins+="[s$k]"; done
ffmpeg -hide_banner -loglevel error -y "${args[@]}" -filter_complex "${filt}${ins}hstack=inputs=$i" "$out"
