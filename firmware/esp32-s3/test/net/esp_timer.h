typedef int esp_timer_handle_t;
typedef struct { void (*callback)(void *); const char *name; } esp_timer_create_args_t;
extern esp_timer_create_args_t timer;
extern int delay;
#define esp_timer_create(c,t) (timer = *(c), *(t) = 1, ESP_OK)
#define esp_timer_start_once(t,d) (delay = (d), ESP_OK)
