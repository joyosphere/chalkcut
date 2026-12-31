#pragma once
#include <stdbool.h>

// One owner. Zero once per boot. Pass the sampled button state, true when down.
typedef enum { BOOT_WAIT_RELEASE, BOOT_WAIT_PRESS, BOOT_CONFIRMED } StationBoot;

// True exactly once, on the first press after observing release.
bool station_boot_sample(StationBoot *boot, bool pressed);

// Required before USB or server use. Does not clear or replace the persistent hold.
bool station_boot_confirmed(const StationBoot *boot);
