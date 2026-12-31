#include "station_boot.h"

bool station_boot_sample(StationBoot *boot, bool pressed, int64_t now) {
    if (boot->confirmed) return false;
    if (!boot->sampled || now < boot->last || now - boot->last > BOOT_MAX_GAP_US) {
        *boot = (StationBoot){.sampled = true, .pressed = pressed, .since = now};
    }
    boot->last = now;
    int64_t elapsed = now - boot->since;
    if (pressed == boot->pressed) {
        boot->confirmed = !pressed && boot->armed && elapsed >= BOOT_SETTLE_US;
        return boot->confirmed;
    }

    boot->since = now;
    boot->pressed = pressed;
    if (pressed) {
        boot->armed = elapsed >= BOOT_RELEASE_US;
    } else {
        boot->armed = boot->armed && elapsed >= BOOT_MIN_PRESS_US && elapsed <= BOOT_MAX_PRESS_US;
    }
    return false;
}

bool station_boot_confirmed(const StationBoot *boot) {
    return boot->confirmed;
}
