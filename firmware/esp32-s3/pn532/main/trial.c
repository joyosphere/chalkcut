#include <stdint.h>
#include <stdio.h>
#include <string.h>
#ifdef ESP_PLATFORM
#include "driver/uart.h"
#include "freertos/task.h"
#if !CONFIG_APP_BUILD_TYPE_RAM || !CONFIG_APP_BUILD_TYPE_PURE_RAM_APP
#error This trial requires a pure RAM build
#endif
static void pause_ms(int ms) {
    vTaskDelay(pdMS_TO_TICKS(ms));
    ESP_ERROR_CHECK(uart_flush_input(UART_NUM_1));
}
static int transmit(const uint8_t *p, int n) {
    return uart_write_bytes(UART_NUM_1, p, n) == n;
}
static int receive(uint8_t *p, int n, int ms) {
    return uart_read_bytes(UART_NUM_1, p, n, pdMS_TO_TICKS(ms)) == n;
}
#endif

static const uint8_t ack[] = {0,0,255,0,255,0};
// PN532 normal frames only. The caller supplies 64 bytes for the response.
static int command(uint8_t cmd, const uint8_t *data, int n, uint8_t *reply) {
    uint8_t frame[64] = {0, 0, 255, n+2, -n-2, 0xd4, cmd};
    if (n) memcpy(frame+7, data, n);
    for (int i = 5; i < n+7; ++i) frame[n+7] -= frame[i];
    if (!transmit(frame, n+9) || !receive(frame, 6, 200) ||
        memcmp(frame, ack, sizeof ack)) return -1;
    if (cmd == 0x8c) puts("PN WAIT");
    if (!receive(frame, 1, cmd == 0x8c ? 60000 : 1000) || !receive(frame+1, 4, 100) ||
        memcmp(frame, "\0\0\xff", 3) || frame[3]+frame[4] != 256) return -1;
    int len = frame[3];
    if (len < 2 || len+2 > 64 || !receive(frame, len+2, 100) ||
        frame[0] != 0xd5 || frame[1] != cmd+1 || frame[len+1]) return -1;
    uint8_t sum = 0;
    for (int i = 0; i <= len; ++i) sum += frame[i];
    if (sum) return -1;
    memcpy(reply, frame+2, len-2);
    return len-2;
}

// TgInitAsTarget may also enter Power Down while waiting for an RF field.
static int wake(void) {
    const uint8_t preamble[] = {0x55,0x55};
    if (!transmit(preamble, 2)) return 0;
    pause_ms(30);
    return 1;
}

static int start(void) {
    uint8_t reply[64], normal = 1;
    for (int i = 0; i < 3; ++i) {
        if (!wake()) continue;
        if (command(2, NULL, 0, reply) == 4 && reply[0] == 0x32 &&
            command(0x14, &normal, 1, reply) == 0) return 1;
    }
    return 0;
}

// File state: 0 before application selection, 1 after it, 3/4 for E103/E104.
static int respond(int *file, const uint8_t *c, int n, uint8_t *out) {
    static const uint8_t aid[] = {0,0xa4,4,0,7,0xd2,0x76,0,0,0x85,1,1,0};
    static const uint8_t uri[] = "\0\x10\xd1\x01\x0cU\x04" "example.org";
    static const uint8_t cc[] = {0,15,0x20,0,32,0,32,4,6,0xe1,4,0,sizeof uri-1,0,255};
    int size = 0, sw = 0x9000;
    if ((n == 12 || n == 13) && !memcmp(c, aid, n)) {
        *file = 1;
    } else if (n == 7 && *file && !memcmp(c, "\0\xa4\0\x0c\2\xe1", 6) &&
               (c[6] == 3 || c[6] == 4)) {
        *file = c[6];
    } else if (n == 5 && !c[0] && c[1] == 0xb0) {
        int offset = c[2]*256 + c[3], limit = *file == 3 ? sizeof cc : sizeof uri-1;
        if (*file < 3) sw = 0x6986;
        else if (!c[4] || offset+c[4] > limit) sw = 0x6b00;
        else {
            size = c[4];
            memcpy(out, (*file == 3 ? cc : uri) + offset, size);
        }
    } else sw = 0x6a82;
    out[size] = sw >> 8;
    out[size+1] = sw;
    return size+2;
}

static int tap(void) {
    // Passive PICC only, SENS_RES, three UID bytes, SEL_RES, unused fields and lengths.
    static const uint8_t target[37] = {5,4,0,1,2,3,0x20};
    uint8_t in[64], out[64];
    int file = 0;
    if (command(0x8c, target, sizeof target, in) < 3 || in[0] != 8) return 0;
    puts("PN TAP");
    for (;;) {
        int n = command(0x86, NULL, 0, in);
        if (n == 1 && in[0] == 0x29) return 1;
        if (n < 2 || in[0]) return 0;
        int size = respond(&file, in+1, n-1, out);
        if (command(0x8e, out, size, in) != 1 || in[0]) return 0;
        if (file == 4 && size > 2) puts("PN NDEF");
    }
}

void app_main(void) {
#ifdef ESP_PLATFORM
    uart_config_t cfg = {.baud_rate=115200, .data_bits=UART_DATA_8_BITS, .parity=UART_PARITY_DISABLE,
        .stop_bits=UART_STOP_BITS_1, .flow_ctrl=UART_HW_FLOWCTRL_DISABLE, .source_clk=UART_SCLK_DEFAULT};
    ESP_ERROR_CHECK(uart_driver_install(UART_NUM_1, 512, 0, 0, NULL, 0));
    ESP_ERROR_CHECK(uart_param_config(UART_NUM_1, &cfg));
    ESP_ERROR_CHECK(uart_set_pin(UART_NUM_1, 17, 18, -1, -1));
#endif
    if (start()) {
        for (int missed = 0; missed < 3;) {
            if (tap()) { missed = 0; continue; }
            if (!wake()) break;
            // A new command aborts the previous one. On exit, send ACK instead.
            if (++missed == 3) transmit(ack, sizeof ack);
        }
    }
    puts("PN STOP");
}
