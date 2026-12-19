// SPDX-License-Identifier: GPL-2.0-or-later
#include "concat.h"
#include <libavutil/error.h>
#include <libavutil/mem.h>
#include <stdio.h>
#include <string.h>

// Use the same UTF-8 paths that OBS passes to the plugin on both platforms.
int main(int argc, char **argv)
{
	char *output = NULL;
	bool cleanup = argc > 1 && !strcmp(argv[1], "cleanup");
	int result = concat_recording_tuple("./Replay ' 한글.mkv",
					    "./Second 녹화.mkv",
					    argc > 2 ? argv[2] : "", cleanup,
					    &output);
	if (result < 0) {
		char error[AV_ERROR_MAX_STRING_SIZE];
		av_strerror(result, error, sizeof(error));
		fprintf(stderr, "%s\n", error);
	}
	av_free(output);
	return result == 0 ? 0 : 1;
}
