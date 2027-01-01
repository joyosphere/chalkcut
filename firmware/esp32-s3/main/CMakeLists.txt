idf_build_get_property(app PROJECT_NAME)
if(app STREQUAL "chalkcut_station")
    idf_component_register(SRCS "station_trial.c" "trial.c" "station_serial.c"
        "station_loop.c" "station_usb.c" "station_adapter.c" "station_net.c" "station_cycle.c"
        "station_provision.c" "station_token.c" "station_attempt.c" "station_dispatch.c" "station_client.c"
        "station_job.c" "station_label.c" "station_observation.c" "station_raster.c" "station_reply.c"
        PRIV_REQUIRES usb nvs_flash esp-tls http_parser esp_driver_uart esp_driver_gpio esp_driver_rmt esp_timer esp_wifi esp_event esp_netif)
    if(STATION_BOOT_TAP)
        target_compile_definitions(${COMPONENT_LIB} PRIVATE STATION_BOOT_TAP)
    endif()
    string(RANDOM suffix)
    set(dir "${CMAKE_BINARY_DIR}/station-${suffix}")
    file(MAKE_DIRECTORY "${dir}")
    set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${STATION_CA}" "${STATION_MARKERS}"
        "${PROJECT_DIR}/marker-list.mjs" "${PROJECT_DIR}/label.mjs" "${PROJECT_DIR}/label-template.mjs"
        "${PROJECT_DIR}/../../apps/checkin/server/src/render-trial-label-zpl.ts")
    execute_process(COMMAND openssl x509 -in "${STATION_CA}" -out "${dir}/station_ca.pem" ERROR_QUIET RESULT_VARIABLE ca)
    if(NOT ca STREQUAL "0")
        message(FATAL_ERROR "Pass -D STATION_CA=<absolute PEM certificate path>")
    endif()
    execute_process(COMMAND node "${PROJECT_DIR}/marker-list.mjs" "${STATION_MARKERS}" "${dir}/station_markers.h"
                    RESULT_VARIABLE markers)
    if(NOT markers STREQUAL "0")
        message(FATAL_ERROR "Pass -D STATION_MARKERS=<absolute marker list path>")
    endif()
    execute_process(COMMAND node "${PROJECT_DIR}/label.mjs" 76 "${dir}/label.h" chalkcut_e2v COMMAND_ERROR_IS_FATAL ANY)
    execute_process(COMMAND node "${PROJECT_DIR}/label-template.mjs" "${dir}/label.h" "${dir}/station_label_template.h"
                    COMMAND_ERROR_IS_FATAL ANY)
    target_add_binary_data(${COMPONENT_LIB} "${dir}/station_ca.pem" TEXT)
    target_include_directories(${COMPONENT_LIB} PRIVATE "." "${dir}")
    target_compile_definitions(${COMPONENT_LIB} PRIVATE STATION_SNTP="${STATION_SNTP}")
    return()
endif()
if(app STREQUAL "chalkcut_e2l")
    idf_component_register(SRCS "video.c" PRIV_REQUIRES esp_driver_rmt esp_timer)
    return()
endif()

if(app STREQUAL "chalkcut_e2v")
    set(marker_src "video.c")
    set(marker_driver esp_driver_rmt)
endif()
idf_component_register(SRCS "main.c" "trial.c" "station_token.c" "station_attempt.c"
    "station_dispatch.c" "station_client.c" ${marker_src}
    PRIV_REQUIRES usb nvs_flash esp-tls http_parser esp_driver_gpio esp_timer ${marker_driver})
if(app STREQUAL "chalkcut_e2v")
    target_compile_definitions(${COMPONENT_LIB} PRIVATE JOB_RESPONSE)
endif()

set(generator "${PROJECT_DIR}/label.mjs")
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS
    "${generator}" "${PROJECT_DIR}/../../apps/checkin/server/src/render-trial-label-zpl.ts")
execute_process(COMMAND node "${generator}" "${TRIAL_MM}" "${CMAKE_BINARY_DIR}/label.h"
                        "${app}" "${PAPER_REFILL}" "${PAPER_REFILL_NEXT}"
                RESULT_VARIABLE generated)
if(NOT generated STREQUAL "0")
    message(FATAL_ERROR "Cannot generate trial label. Use Node 26 and -D TRIAL_MM=72 or 76.")
endif()
target_include_directories(${COMPONENT_LIB} PRIVATE "${CMAKE_BINARY_DIR}")
