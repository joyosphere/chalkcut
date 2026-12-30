#!/bin/sh
set -eu
out="${1:?Supply a fresh build directory}"
shift
node label.mjs 76 "$out/label.h" chalkcut_e2v
node label-template.mjs "$out/label.h" "$out/station_label_template.h"
set -- -std=c11 -Wall -Wextra -Werror -Imain -Itest/attempt -I"$out" "$@"
cc "$@" -Dstation_reply_end=finish -Dstation_observation_start=begin -c main/station_cycle.c -o "$out/cycle.o"
cc "$@" "$out/cycle.o" test/cycle/host.c main/station_job.c main/station_label.c main/station_raster.c \
    main/station_reply.c main/station_observation.c main/station_dispatch.c -o "$out/host"
"$out/host"
