#include "station_boot.h"

bool station_boot_sample(StationBoot *boot, bool pressed) {
    if (*boot == BOOT_WAIT_RELEASE && !pressed) *boot = BOOT_WAIT_PRESS;
    if (*boot != BOOT_WAIT_PRESS || !pressed) return false;
    *boot = BOOT_CONFIRMED;
    return true;
}

bool station_boot_confirmed(const StationBoot *boot) {
    return *boot == BOOT_CONFIRMED;
}
