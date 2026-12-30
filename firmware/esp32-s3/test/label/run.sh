#!/bin/sh
set -eu
export LABEL_DIR="${1:?Supply a fresh build directory}"
shift
node label.mjs 76 "$LABEL_DIR/label.h" chalkcut_e2v
node label-template.mjs "$LABEL_DIR/label.h" "$LABEL_DIR/station_label_template.h"
cc -std=c11 -Wall -Wextra -Werror "$@" -Imain -I"$LABEL_DIR" test/label/host.c \
    main/station_job.c main/station_label.c main/station_raster.c -o "$LABEL_DIR/host"
node --test test/label/label.test.mjs
