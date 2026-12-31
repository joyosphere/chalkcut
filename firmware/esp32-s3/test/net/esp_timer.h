typedef int esp_timer_handle_t;
typedef struct { void (*callback)(void *); const char *name; } esp_timer_create_args_t;
extern esp_timer_create_args_t timers[2];
extern int created, delay[2];
#define esp_timer_create(c,t) (*(t) = created++, timers[*(t)] = *(c), ESP_OK)
#define esp_timer_start_once(t,d) (delay[t] ? ESP_ERR_INVALID_STATE : (delay[t] = (d), ESP_OK))
#define esp_timer_stop(t) (delay[t] = 0, ESP_OK)
