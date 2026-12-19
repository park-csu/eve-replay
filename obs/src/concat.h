// SPDX-License-Identifier: GPL-2.0-or-later
#pragma once

#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

// On success *output is the published path (free with av_free).
// Negative AVERROR values indicate a failure. A positive result means that
// a verified output was published but an original could not be removed.
int concat_recording_tuple(const char *replay, const char *recording,
			   const char *directory, bool cleanup, char **output);

#ifdef __cplusplus
}
#endif
