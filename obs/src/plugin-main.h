// SPDX-License-Identifier: GPL-2.0-or-later
#pragma once

#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

// Only file discovery and EVE client detection depend on the host OS.
struct log_monitor;
char *default_game_logs(void); // bfree()
struct log_monitor *open_game_logs(const char *directory);
bool poll_game_logs(struct log_monitor *monitor, int *recent);
void close_game_logs(struct log_monitor *monitor);
int eve_clients_active(void); // 1 present, 0 absent, -1 unavailable

#ifdef __cplusplus
}
#endif
