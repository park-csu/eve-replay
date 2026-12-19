// SPDX-License-Identifier: GPL-2.0-or-later
// Exercise the shared OBS callbacks with a deterministic clock.
// Only the frontend controls and the merge queue are simulated.
#include <obs-module.h>
#include <obs-frontend-api.h>
#include <util/platform.h>
#include <util/task.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define CHECK(condition)                                                  \
	do {                                                              \
		if (!(condition)) {                                       \
			fprintf(stderr, "Line %d failed: %s\n", __LINE__, \
				#condition);                              \
			exit(1);                                          \
		}                                                         \
	} while (0)

static uint64_t clock_ms;
static bool manual, fake_buffer, immediate;
static const char *recorded_path;
static char actions[32];
static void *queued;
static void event(enum obs_frontend_event e);

static void action(char value)
{
	size_t n = strlen(actions);
	CHECK(n + 1 < sizeof(actions));
	actions[n] = value;
	actions[n + 1] = 0;
}

static bool enqueue(void *clips)
{
	CHECK(!queued);
	queued = clips;
	action('M');
	return true;
}

static void start(void)
{
	action('R');
	event(OBS_FRONTEND_EVENT_RECORDING_STARTING);
	if (immediate)
		event(OBS_FRONTEND_EVENT_RECORDING_STARTED);
}

#define os_gettime_ns() (clock_ms * 1000000)
#define obs_frontend_recording_active() (manual)
#define obs_frontend_recording_start() start()
#define obs_frontend_recording_stop() action('T')
#define obs_frontend_replay_buffer_active() (fake_buffer)
#define obs_frontend_replay_buffer_save() action('S')
#define obs_frontend_replay_buffer_stop() action('B')
#define obs_frontend_get_last_recording() bstrdup(recorded_path)
#define obs_frontend_get_last_replay() bstrdup("replay.mkv")
#define os_task_queue_queue_task(queue, task, param) enqueue(param)
#include "../src/plugin-main.c"

static void reset(void)
{
	free_tuple(recorder.clips);
	free_tuple(queued);
	queued = NULL;
	memset(&recorder, 0, sizeof(recorder));
	recorder.source = (obs_source_t *)&recorder;
	recorder.merges = (os_task_queue_t *)&recorder;
	recorder.output = "out";
	recorder.active = recorder.always = recorder.concat = true;
	recorder.grace_ms = 120000;
	clock_ms = 1000;
	actions[0] = 0;
	fake_buffer = true;
	immediate = false;
	manual = false;
	recorded_path = "main.mkv";
}

static void tick(uint64_t ms, bool combat)
{
	clock_ms = ms;
	struct observation *sample = bzalloc(sizeof(*sample));
	sample->combat = combat;
	sample->clients = -1;
	observe(sample);
}

static void event(enum obs_frontend_event e)
{
	source_defaults_frontend_event_cb(e, NULL);
}

int main(void)
{
	reset();
	tick(1000, true);
	// Both calls happen before any recording callback or encoder frame.
	CHECK(!strcmp(actions, "RS"));
	event(OBS_FRONTEND_EVENT_RECORDING_STARTED);
	event(OBS_FRONTEND_EVENT_REPLAY_BUFFER_SAVED);
	tick(90000, true);
	tick(209999, false);
	CHECK(!strcmp(actions, "RS"));
	tick(210000, false);
	tick(211000, false);
	CHECK(!strcmp(actions, "RST"));
	event(OBS_FRONTEND_EVENT_RECORDING_STOPPED);
	CHECK(!strcmp(actions, "RSTM"));
	struct recording_tuple *clips = queued;
	CHECK(!strcmp(clips->replay, "replay.mkv") &&
	      !strcmp(clips->recording, "main.mkv"));
	CHECK(!strcmp(clips->directory, "out") && !clips->cleanup);

	reset();
	immediate = true;
	tick(1000, true);
	event(OBS_FRONTEND_EVENT_REPLAY_BUFFER_SAVED);
	event(OBS_FRONTEND_EVENT_RECORDING_STOPPED);
	CHECK(!strcmp(actions, "RSM") && queued);

	reset();
	tick(1000, true);
	event(OBS_FRONTEND_EVENT_RECORDING_STARTED);
	event(OBS_FRONTEND_EVENT_REPLAY_BUFFER_SAVED);
	tick(121000, false);
	tick(121500, true); // A single new combat event during output shutdown.
	CHECK(!strcmp(actions, "RST"));
	event(OBS_FRONTEND_EVENT_RECORDING_STOPPED);
	tick(122000, false);
	CHECK(!strcmp(actions, "RSTMRS"));

	reset();
	recorder.cleanup = true;
	tick(1000, true);
	event(OBS_FRONTEND_EVENT_RECORDING_STARTED);
	event(OBS_FRONTEND_EVENT_REPLAY_BUFFER_SAVED);
	recorded_path = "last-segment.mkv";
	event(OBS_FRONTEND_EVENT_RECORDING_STOPPED);
	CHECK(!queued && !recorder.clips);

	reset();
	tick(1000, true); // The automatic attempt fails before STARTED.
	event(OBS_FRONTEND_EVENT_REPLAY_BUFFER_SAVED);
	manual = true;
	event(OBS_FRONTEND_EVENT_RECORDING_STARTING);
	event(OBS_FRONTEND_EVENT_RECORDING_STARTED);
	tick(130000, false);
	event(OBS_FRONTEND_EVENT_RECORDING_STOPPED);
	CHECK(!strcmp(actions, "RS") && !queued);

	reset();
	manual = true;
	event(OBS_FRONTEND_EVENT_RECORDING_STARTING);
	event(OBS_FRONTEND_EVENT_RECORDING_STARTED);
	tick(1000, true);
	tick(130000, false);
	event(OBS_FRONTEND_EVENT_RECORDING_STOPPED);
	stop_own_buffer();
	CHECK(!*actions);

	reset();
	fake_buffer = false;
	tick(1000, true);
	event(OBS_FRONTEND_EVENT_RECORDING_STARTED);
	tick(121000, false);
	event(OBS_FRONTEND_EVENT_RECORDING_STOPPED);
	CHECK(!strcmp(actions, "RT") && !queued);

	reset();
	tick(1000, true);
	event(OBS_FRONTEND_EVENT_RECORDING_STARTED);
	event(OBS_FRONTEND_EVENT_RECORDING_STOPPED);
	CHECK(!queued);
	tick(2000, true); // A late replay belongs to the previous recording.
	CHECK(!strcmp(actions, "RS"));
	event(OBS_FRONTEND_EVENT_REPLAY_BUFFER_SAVED);
	CHECK(!strcmp(actions, "RSM"));
	event(OBS_FRONTEND_EVENT_REPLAY_BUFFER_SAVED);
	CHECK(!strcmp(actions, "RSM"));
	tick(3000, false);
	CHECK(!strcmp(actions, "RSMRS"));

	reset();
	tick(1000, true);
	tick(17000, false); // start failed
	event(OBS_FRONTEND_EVENT_REPLAY_BUFFER_SAVED);
	tick(122000, false);
	CHECK(!strcmp(actions, "RS") && !queued);
	CHECK(!recorder.started_recording);

	reset();
	tick(1000, true);
	event(OBS_FRONTEND_EVENT_RECORDING_STARTED);
	tick(32000, false); // no replay callback
	event(OBS_FRONTEND_EVENT_RECORDING_STOPPED);
	event(OBS_FRONTEND_EVENT_REPLAY_BUFFER_SAVED);
	CHECK(!queued);

#if LIBOBS_API_MAJOR_VER >= 33
	reset();
	event(OBS_FRONTEND_EVENT_REPLAY_BUFFER_SAVING); // manual save in progress
	tick(1000, true);
	event(OBS_FRONTEND_EVENT_RECORDING_STARTED);
	event(OBS_FRONTEND_EVENT_REPLAY_BUFFER_SAVED);
	event(OBS_FRONTEND_EVENT_RECORDING_STOPPED);
	CHECK(!strcmp(actions, "R") && !queued);
#endif

	reset();
	recorder.active = false;
	tick(1000, true);
	CHECK(!*actions);
	puts("Upstream recording order, grace period, ownership and late callbacks passed");
	return 0;
}
