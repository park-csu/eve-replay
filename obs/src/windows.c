// SPDX-License-Identifier: GPL-2.0-or-later
// Windows observer based on JesseSwale/obs-fightrecorder 0.5.0.
// Copyright (C) 2024-2025, Jesse Swale
#include "plugin-main.h"

#include <windows.h>
#include <shlobj.h>
#include <util/bmem.h>
#include <util/dstr.h>
#include <util/platform.h>
#include <wchar.h>

char *default_game_logs(void)
{
	PWSTR documents = NULL;
	if (FAILED(SHGetKnownFolderPath(&FOLDERID_Documents,
					KF_FLAG_DONT_VERIFY, NULL, &documents)))
		return bstrdup("");
	struct dstr path = {0};
	dstr_from_wcs(&path, documents);
	CoTaskMemFree(documents);
	dstr_cat(&path, "\\EVE\\logs\\Gamelogs");
	return path.array;
}

static BOOL CALLBACK EnumWindowsProc(HWND hwnd, LPARAM data)
{
	wchar_t title[512];
	if (IsWindowVisible(hwnd) && GetWindowTextW(hwnd, title, 512) &&
	    wcsstr(title, L"EVE - ")) {
		*(bool *)data = true;
		return FALSE;
	}
	return TRUE;
}

int eve_clients_active(void)
{
	bool active = false;
	BOOL ok = EnumWindows(EnumWindowsProc, (LPARAM)&active);
	return active ? 1 : (ok ? 0 : -1);
}

struct logfile {
	struct logfile *next;
	wchar_t *name;
	ULONGLONG id;
	bool initialized;
	LONGLONG position;
	char tail[sizeof("has applied bonuses to")];
	char anchor[32];
	DWORD anchor_size;
};

struct log_monitor {
	wchar_t *directory;
	struct logfile *head;
	FILETIME since;
	bool baseline;
};

struct log_monitor *open_game_logs(const char *directory)
{
	struct log_monitor *logs = bzalloc(sizeof(*logs));
	os_utf8_to_wcs_ptr(directory, 0, &logs->directory);
	GetSystemTimeAsFileTime(&logs->since);
	logs->baseline = true;
	return logs;
}

static void free_log(struct logfile *file)
{
	bfree(file->name);
	bfree(file);
}

void close_game_logs(struct log_monitor *logs)
{
	while (logs->head) {
		struct logfile *next = logs->head->next;
		free_log(logs->head);
		logs->head = next;
	}
	bfree(logs->directory);
	bfree(logs);
}

static bool read_new_lines(struct logfile *cursor, HANDLE file)
{
	LARGE_INTEGER position = {.QuadPart = cursor->position};
	if (!SetFilePointerEx(file, position, NULL, FILE_BEGIN))
		return false;

	bool combat = false;
	char text[8192 + sizeof(cursor->tail)];
	for (int block = 0; block < 64; block++) {
		DWORD bytes;
		size_t used = strlen(cursor->tail);
		memcpy(text, cursor->tail, used);
		if (!ReadFile(file, text + used, 8192, &bytes, NULL) || !bytes)
			break;
		cursor->position += bytes;
		// Keep English markers across writes, including UTF-16 game logs.
		size_t end = used;
		for (size_t i = used; i < used + bytes; i++)
			if (text[i])
				text[end++] = text[i];
		text[end] = 0;
		const char *markers[] = {"combat", "has applied bonuses to"};
		for (int i = 0; i < 2; i++) {
			size_t overlap = strlen(markers[i]) - 1;
			if (strstr(text + (used > overlap ? used - overlap : 0),
				   markers[i]))
				combat = true;
		}
		size_t keep = sizeof(cursor->tail) - 2;
		if (end < keep)
			keep = end;
		memcpy(cursor->tail, text + end - keep, keep + 1);
	}
	return combat;
}

static bool read_at(HANDLE file, LONGLONG offset, char *bytes, DWORD count)
{
	LARGE_INTEGER position = {.QuadPart = offset};
	DWORD n;
	return SetFilePointerEx(file, position, NULL, FILE_BEGIN) &&
	       ReadFile(file, bytes, count, &n, NULL) && n == count;
}

// Preserve enumeration order so a normal poll walks the list just once.
static struct logfile *take_log(struct logfile **remaining, const wchar_t *name)
{
	while (*remaining && _wcsicmp((*remaining)->name, name))
		remaining = &(*remaining)->next;
	struct logfile *cursor = *remaining;
	if (cursor) {
		*remaining = cursor->next;
		cursor->next = NULL;
	} else {
		cursor = bzalloc(sizeof(*cursor));
		cursor->name = bwstrdup(name);
	}
	return cursor;
}

static bool update_log(struct log_monitor *logs, struct logfile *cursor,
		       const WIN32_FIND_DATAW *entry, bool recent)
{
	bool baseline =
		logs->baseline ||
		(!cursor->initialized &&
		 CompareFileTime(&entry->ftLastWriteTime, &logs->since) < 0);
	cursor->initialized = true;
	if (baseline || !recent) {
		cursor->position = ((LONGLONG)entry->nFileSizeHigh << 32) |
				   entry->nFileSizeLow;
		cursor->anchor_size = 0;
		cursor->tail[0] = 0;
		if (!recent)
			return false;
	}

	size_t path_size = wcslen(logs->directory) + wcslen(cursor->name) + 2;
	wchar_t *path = bmalloc(path_size * sizeof(*path));
	swprintf(path, path_size, L"%ls\\%ls", logs->directory, cursor->name);
	HANDLE file = CreateFileW(
		path, GENERIC_READ,
		FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL,
		OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT, NULL);
	bfree(path);
	if (file == INVALID_HANDLE_VALUE)
		return false;
	BY_HANDLE_FILE_INFORMATION info;
	bool combat = false;
	if (GetFileInformationByHandle(file, &info) &&
	    !(info.dwFileAttributes &
	      (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY))) {
		LONGLONG length = ((LONGLONG)info.nFileSizeHigh << 32) |
				  info.nFileSizeLow;
		ULONGLONG id = ((ULONGLONG)info.nFileIndexHigh << 32) |
			       info.nFileIndexLow;
		// Detect truncate-and-rewrite even if the replacement grew past the old EOF.
		char previous[sizeof(cursor->anchor)];
		DWORD n = cursor->anchor_size;
		if ((cursor->id && cursor->id != id) ||
		    cursor->position > length ||
		    (n && read_at(file, cursor->position - n, previous, n) &&
		     memcmp(cursor->anchor, previous, n))) {
			cursor->position = 0;
			cursor->tail[0] = 0;
		}
		cursor->id = id;
		if (length > cursor->position)
			combat = read_new_lines(cursor, file);
		n = cursor->position < (LONGLONG)sizeof(cursor->anchor)
			    ? (DWORD)cursor->position
			    : (DWORD)sizeof(cursor->anchor);
		cursor->anchor_size = n && read_at(file, cursor->position - n,
						   cursor->anchor, n)
					      ? n
					      : 0;
	}
	CloseHandle(file);
	return combat;
}

bool poll_game_logs(struct log_monitor *logs, int *recent)
{
	*recent = -1;
	if (!logs->directory || !*logs->directory)
		return false;
	size_t size = wcslen(logs->directory) + 8;
	wchar_t *mask = bmalloc(size * sizeof(*mask));
	swprintf(mask, size, L"%ls\\*.txt", logs->directory);
	WIN32_FIND_DATAW entry;
	HANDLE search = FindFirstFileW(mask, &entry);
	DWORD error = GetLastError();
	bfree(mask);
	if (search == INVALID_HANDLE_VALUE && error != ERROR_FILE_NOT_FOUND) {
		logs->baseline = false;
		return false;
	}

	FILETIME now;
	GetSystemTimeAsFileTime(&now);
	ULARGE_INTEGER cutoff = {.LowPart = now.dwLowDateTime,
				 .HighPart = now.dwHighDateTime};
	cutoff.QuadPart -= 86400ULL * 10000000;
	FILETIME yesterday = {cutoff.LowPart, cutoff.HighPart};
	bool combat = false;
	*recent = 0;
	struct logfile *remaining = logs->head;
	logs->head = NULL;
	struct logfile **append = &logs->head;
	if (search != INVALID_HANDLE_VALUE) {
		do {
			if (entry.dwFileAttributes &
			    (FILE_ATTRIBUTE_DIRECTORY |
			     FILE_ATTRIBUTE_REPARSE_POINT))
				continue;
			bool current = CompareFileTime(&entry.ftLastWriteTime,
						       &yesterday) >= 0;
			if (current)
				(*recent)++;
			// Keep dormant cursors, so a client resuming tomorrow cannot
			// trigger a recording from yesterday's history.
			struct logfile *file =
				take_log(&remaining, entry.cFileName);
			*append = file;
			append = &file->next;
			combat |= update_log(logs, file, &entry, current);
		} while (FindNextFileW(search, &entry));
		FindClose(search);
	}
	logs->baseline = false;
	while (remaining) {
		struct logfile *file = remaining;
		remaining = file->next;
		free_log(file);
	}
	return combat;
}
