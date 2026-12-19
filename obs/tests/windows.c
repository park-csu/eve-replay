// SPDX-License-Identifier: GPL-2.0-or-later
#include "plugin-main.h"
#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
#include <wchar.h>

#define CHECK(condition)                                                  \
	do {                                                              \
		if (!(condition)) {                                       \
			fprintf(stderr, "Line %d failed: %s\n", __LINE__, \
				#condition);                              \
			exit(1);                                          \
		}                                                         \
	} while (0)

static void write_log(const wchar_t *file, const char *mode, const char *bytes,
		      size_t count)
{
	FILE *log = _wfopen(file, mode[0] == 'w' ? L"wb" : L"ab");
	CHECK(log && fwrite(bytes, 1, count, log) == count);
	CHECK(fclose(log) == 0);
}

#define APPEND(file, text) write_log(file, "a", text, sizeof(text) - 1)
#define REPLACE(file, text) write_log(file, "w", text, sizeof(text) - 1)

int main(void)
{
	wchar_t folder[MAX_PATH], temp[MAX_PATH], original[MAX_PATH];
	CHECK(GetCurrentDirectoryW(MAX_PATH, original) < MAX_PATH);
	CHECK(GetTempPathW(MAX_PATH, temp) > 0);
	CHECK(GetTempFileNameW(temp, L"eve", 0, folder));
	CHECK(DeleteFileW(folder) && CreateDirectoryW(folder, NULL) &&
	      SetCurrentDirectoryW(folder));

	const wchar_t *one = L"조종사 1.TXT", *two = L"Pilot 2.txt",
		      *old = L"stale.txt";
	APPEND(one, "(combat) historical\r\n");
	APPEND(old, "(combat) historical\r\n");
	HANDLE h = CreateFileW(old, FILE_WRITE_ATTRIBUTES, 0, NULL,
			       OPEN_EXISTING, 0, NULL);
	FILETIME time = {0, 1};
	CHECK(h != INVALID_HANDLE_VALUE && SetFileTime(h, NULL, NULL, &time));
	CloseHandle(h);

	struct log_monitor *logs = open_game_logs(".");
	int recent;
	CHECK(!poll_game_logs(logs, &recent) && recent == 1);
	APPEND(old, "back online");
	CHECK(!poll_game_logs(logs, &recent) && recent == 2);
	APPEND(two, "(combat) new\r\n");
	CHECK(poll_game_logs(logs, &recent) && recent == 3);
	CHECK(!poll_game_logs(logs, &recent));
	APPEND(one, "has applied bon");
	APPEND(two, "uses to");
	CHECK(!poll_game_logs(logs, &recent));
	APPEND(one, "uses to fleet");
	CHECK(poll_game_logs(logs, &recent));
	APPEND(one, "quiet");
	CHECK(!poll_game_logs(logs, &recent));
	APPEND(two, "c\0o\0m\0b\0a\0t\0");
	CHECK(poll_game_logs(logs, &recent));
	REPLACE(two, "combat");
	CHECK(poll_game_logs(logs, &recent));
	APPEND(two, "quiet");
	CHECK(!poll_game_logs(logs, &recent));
	REPLACE(two, "combat and a much longer replacement");
	CHECK(poll_game_logs(logs, &recent));
	CHECK(DeleteFileW(two) && !poll_game_logs(logs, &recent) &&
	      recent == 2);
	close_game_logs(logs);
	CHECK(DeleteFileW(one) && DeleteFileW(old));
	CHECK(SetCurrentDirectoryW(original) && RemoveDirectoryW(folder));
	puts("Windows game logs passed");
	return 0;
}
