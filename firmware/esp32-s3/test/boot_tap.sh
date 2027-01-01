set -eu
out=$(mktemp -d)
# Replace the SDK and the USB/serial event loop, keeping app_main and the UART writer.
cp main/station_trial.c "$out/"
mkdir "$out/driver"
touch "$out/driver/gpio.h" "$out/driver/uart.h" "$out/esp_system.h" "$out/esp_timer.h" \
    "$out/nvs_flash.h" "$out/station_markers.h" "$out/station_trial.h" "$out/trial.h"
for flag in -DSTATION_BOOT_TAP ""; do
    cc -std=gnu11 -Wall -Wextra -Werror -Wno-unused-parameter -Wno-unused-function \
        -I"$out" -Imain -Itest/adapter -Itest/attempt $flag "$@" test/boot_tap.c -o "$out/test"
    "$out/test"
done
