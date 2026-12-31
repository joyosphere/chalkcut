#pragma once
#include <stdbool.h>
#include <stdint.h>

enum {
    BOOT_RELEASE_US = 200000,    // Require a stable release after reset or a rejected press.
    BOOT_MIN_PRESS_US = 100000,  // Reject contact bounce and brief noise.
    BOOT_MAX_PRESS_US = 2000000, // Reject a line held by a serial program.
    BOOT_MAX_GAP_US = 50000,     // Do not count unobserved time across a sampling gap.
};

typedef struct {
    int64_t since, last;
    bool sampled, pressed, armed, confirmed;
} StationBoot;

// One owner, zero once per boot. Sample every <=20 ms, nonnegative monotonic us.
// DTR drives BOOT (GPIO0); RTS drives reset. Keep an existing connection.
// Only open an unused port with idf.py monitor --no-reset.
// True only on release ending the first qualified press.
bool station_boot_sample(StationBoot *boot, bool pressed, int64_t now);

// Until confirmed: settings returns false. Gating in start stops polling for the boot.
// No USB or server use before confirmation. Never override the persistent hold.
bool station_boot_confirmed(const StationBoot *boot);
