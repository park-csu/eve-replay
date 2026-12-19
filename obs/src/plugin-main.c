/*
obs-fightrecorder
Copyright (C) 2024-2025, Jesse Swale

This program is free software; you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation; either version 2 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU General Public License for more details.

You should have received a copy of the GNU General Public License along
with this program. If not, see <https://www.gnu.org/licenses/>
*/
// Shared Windows and Linux port of the original 0.5.0 recording flow.
#include <errno.h>
#include <obs-module.h>
#include <obs-frontend-api.h>
#include <util/platform.h>
#include <util/task.h>
#include <util/threading.h>
#include <libavutil/error.h>
#include <libavutil/mem.h>
#include <plugin-support.h>

#include "plugin-main.h"
#include "properties.h"
#include "concat.h"

OBS_DECLARE_MODULE()
OBS_MODULE_USE_DEFAULT_LOCALE(PLUGIN_NAME, "en-US")
OBS_MODULE_AUTHOR("Jesse Swale and contributors")

static const char config_file[] = "obs-fightrecorder.json";
static const char source_id[] = "fightrecorder-source";

struct recording_tuple {
	char *replay;
	char *first_recording;
	char *recording;
	char *directory;
	bool cleanup;
};

struct watcher {
	pthread_t thread;
	os_event_t *stop;
	unsigned generation;
	char *directory;
	bool check_clients;
};

struct observation {
	unsigned generation;
	bool combat;
	int recent;
	int clients;
};

// Only the frontend thread touches this state. Workers own their arguments.
static struct {
	obs_source_t *source;
	os_task_queue_t *merges;
	struct watcher *watcher;
	unsigned generation;
	int recent;
	bool active, always, concat, cleanup;
	bool own_buffer, starting_buffer, replay_busy;
	bool requesting, starting, started_recording, confirmed, stopping;
	bool awaiting_replay, pending_combat;
	uint64_t grace_ms, stop_at, start_deadline, replay_deadline,
		buffer_deadline, idle_since;
	char *output;
	struct recording_tuple *clips;
} recorder;

static uint64_t now_ms(void)
{
	return os_gettime_ns() / 1000000;
}

const char *obs_module_name(void)
{
	return "EVE Fight Recorder";
}

static void free_tuple(struct recording_tuple *clips)
{
	if (clips) {
		bfree(clips->replay);
		bfree(clips->first_recording);
		bfree(clips->recording);
		bfree(clips->directory);
		bfree(clips);
	}
}

static void merge_recording(void *param)
{
	struct recording_tuple *clips = param;
	char *output = NULL;
	int rc = concat_recording_tuple(clips->replay, clips->recording,
					clips->directory, clips->cleanup,
					&output);
	if (rc < 0) {
		char error[AV_ERROR_MAX_STRING_SIZE];
		av_strerror(rc, error, sizeof(error));
		obs_log(LOG_WARNING,
			"Merge failed (%s). Kept originals: %s and %s", error,
			clips->replay, clips->recording);
	} else {
		obs_log(LOG_INFO, "Saved merged fight: %s", output);
		if (rc > 0)
			obs_log(LOG_WARNING,
				"Could not remove all original clips.");
	}
	av_free(output);
	free_tuple(clips);
}

static void finish_tuple(void)
{
	struct recording_tuple *clips = recorder.clips;
	recorder.clips = NULL;
	recorder.awaiting_replay = false;
	if (clips && clips->replay && clips->recording && recorder.concat &&
	    recorder.merges) {
		clips->cleanup &= recorder.active && recorder.cleanup;
		if (os_task_queue_queue_task(recorder.merges, merge_recording,
					     clips))
			return;
		obs_log(LOG_WARNING, "Could not queue merge. Kept both clips.");
	}
	free_tuple(clips);
}

// The upstream order matters: start recording, then save the buffer immediately.
// Do not wait for encoder frames or remove overlapping packets at the join.
static void save_replay_buffer_start_recording(void)
{
	if (!recorder.active || recorder.started_recording ||
	    recorder.starting || obs_frontend_recording_active())
		return;

	finish_tuple();
	recorder.started_recording = true;
	recorder.confirmed = false;
	recorder.stopping = false;
	recorder.start_deadline = now_ms() + 15000;
	// OBS may dispatch RECORDING_STARTED before recording_start returns.
	recorder.clips = bzalloc(sizeof(*recorder.clips));
	obs_log(LOG_INFO, "Combat detected. Starting recording.");
	recorder.requesting = true;
	obs_frontend_recording_start();
	recorder.requesting = false;

	if (recorder.started_recording && obs_frontend_replay_buffer_active() &&
	    !recorder.replay_busy) {
		recorder.clips->directory = bstrdup(recorder.output);
		recorder.clips->cleanup = recorder.cleanup;
		recorder.awaiting_replay = true;
		recorder.replay_deadline = now_ms() + 30000;
		obs_frontend_replay_buffer_save();
	} else {
		finish_tuple();
	}
}

static void stop_recording(void)
{
	if (recorder.started_recording && recorder.confirmed &&
	    !recorder.stopping) {
		recorder.stopping = true;
		obs_log(LOG_INFO, "Stopping fight recording.");
		obs_frontend_recording_stop();
	}
}

static void start_replaybuffer_if_active(void)
{
	if (!recorder.active || recorder.starting_buffer ||
	    obs_frontend_replay_buffer_active())
		return;
	obs_output_t *buffer = obs_frontend_get_replay_buffer_output();
	if (!buffer) {
		obs_log(LOG_WARNING,
			"Enable Replay Buffer in OBS Output settings.");
		return;
	}
	obs_output_release(buffer);
	recorder.starting_buffer = true;
	recorder.buffer_deadline = now_ms() + 15000;
	obs_frontend_replay_buffer_start();
}

static void stop_own_buffer(void)
{
	if (recorder.own_buffer && obs_frontend_replay_buffer_active())
		obs_frontend_replay_buffer_stop();
	recorder.own_buffer = false;
}

static void observe(void *param)
{
	struct observation sample = *(struct observation *)param;
	bfree(param);
	if (!recorder.source || sample.generation != recorder.generation)
		return;
	const uint64_t now = now_ms();
	if (recorder.recent != sample.recent) {
		recorder.recent = sample.recent;
		if (sample.recent < 0)
			obs_log(LOG_WARNING,
				"Game logs unavailable. Retrying.");
		else
			obs_log(LOG_INFO, "Watching %d recent game logs.",
				sample.recent);
	}
	if (recorder.starting_buffer && now >= recorder.buffer_deadline) {
		recorder.starting_buffer = false;
		obs_log(LOG_WARNING, "Replay buffer start was not confirmed.");
	}
	if (recorder.active && !recorder.always) {
		if (sample.clients == 1) {
			recorder.idle_since = 0;
			start_replaybuffer_if_active();
		} else if (sample.clients == 0) {
			if (!recorder.idle_since)
				recorder.idle_since = now;
			if (now - recorder.idle_since >= 300000 &&
			    !recorder.started_recording)
				stop_own_buffer();
		}
	}
	if ((recorder.awaiting_replay || recorder.replay_busy) &&
	    now >= recorder.replay_deadline) {
		recorder.replay_busy = false;
		finish_tuple();
		obs_log(LOG_WARNING,
			"Replay save timed out. Kept original files.");
	}
	if ((recorder.started_recording || recorder.starting) &&
	    !recorder.confirmed && now >= recorder.start_deadline) {
		recorder.started_recording = recorder.starting = false;
		finish_tuple();
		obs_log(LOG_WARNING, "Recording start was not confirmed.");
	}
	if (sample.combat && recorder.active) {
		recorder.stop_at = now + recorder.grace_ms;
		// A new fight can start while OBS is closing the previous file.
		// Keep the event until that recording and its replay are paired.
		recorder.pending_combat =
			(recorder.started_recording && recorder.stopping) ||
			(!recorder.started_recording &&
			 recorder.awaiting_replay);
	}
	if (now >= recorder.stop_at) {
		recorder.pending_combat = false;
		stop_recording();
	} else if ((sample.combat || recorder.pending_combat) &&
		   !recorder.stopping && !recorder.awaiting_replay) {
		recorder.pending_combat = false;
		save_replay_buffer_start_recording();
	}
}

static void *monitor_file_and_control_recording(void *param)
{
	struct watcher *watcher = param;
	struct log_monitor *logs = open_game_logs(watcher->directory);
	uint64_t next_check = 0;
	do {
		struct observation *sample = bzalloc(sizeof(*sample));
		sample->generation = watcher->generation;
		sample->combat = poll_game_logs(logs, &sample->recent);
		sample->clients = -1;
		if (watcher->check_clients && now_ms() >= next_check) {
			next_check = now_ms() + 30000;
			sample->clients = eve_clients_active();
		}
		obs_queue_task(OBS_TASK_UI, observe, sample, false);
	} while (os_event_timedwait(watcher->stop, 1000) == ETIMEDOUT);
	close_game_logs(logs);
	return NULL;
}

static void stop_observer_thread(void)
{
	struct watcher *watcher = recorder.watcher;
	recorder.generation++;
	if (!watcher)
		return;
	os_event_signal(watcher->stop);
	pthread_join(watcher->thread, NULL);
	os_event_destroy(watcher->stop);
	bfree(watcher->directory);
	bfree(watcher);
	recorder.watcher = NULL;
}

static void start_observer_thread(const char *directory)
{
	struct watcher *watcher = bzalloc(sizeof(*watcher));
	watcher->directory = bstrdup(directory);
	watcher->generation = recorder.generation;
	watcher->check_clients = !recorder.always;
	if (os_event_init(&watcher->stop, OS_EVENT_TYPE_MANUAL) ||
	    pthread_create(&watcher->thread, NULL,
			   monitor_file_and_control_recording, watcher)) {
		if (watcher->stop)
			os_event_destroy(watcher->stop);
		bfree(watcher->directory);
		bfree(watcher);
		obs_log(LOG_ERROR, "Unable to start the game log observer.");
		return;
	}
	recorder.watcher = watcher;
}

static void dummy_source_defaults(obs_data_t *settings)
{
	char *logs = default_game_logs();
	obs_data_set_default_string(settings, "fightrecorder_logs_dir", logs);
	bfree(logs);
	obs_data_set_default_string(settings, "fightrecorder_concat_output_dir",
				    "");
	obs_data_set_default_bool(settings, "fightrecorder_active", true);
	obs_data_set_default_int(settings, "fightrecorder_grace_period", 120);
	obs_data_set_default_bool(
		settings, "fightrecorder_replay_buffer_always_on", true);
	obs_data_set_default_bool(settings, "fightrecorder_concat", true);
	obs_data_set_default_bool(settings, "fightrecorder_delete_after_concat",
				  false);
}

static void apply_settings(obs_data_t *settings)
{
	const char *directory =
		obs_data_get_string(settings, "fightrecorder_logs_dir");
	const bool active = obs_data_get_bool(settings, "fightrecorder_active");
	const bool always = obs_data_get_bool(
		settings, "fightrecorder_replay_buffer_always_on");
	const bool restart = active != recorder.active ||
			     always != recorder.always || !recorder.watcher ||
			     strcmp(recorder.watcher->directory, directory);
	long long grace =
		obs_data_get_int(settings, "fightrecorder_grace_period");
	recorder.grace_ms =
		(grace < 10 ? 10 : (grace > 99999 ? 99999 : grace)) * 1000;
	recorder.active = active;
	recorder.always = always;
	recorder.concat = obs_data_get_bool(settings, "fightrecorder_concat");
	recorder.cleanup = obs_data_get_bool(
		settings, "fightrecorder_delete_after_concat");
	bfree(recorder.output);
	recorder.output = bstrdup(obs_data_get_string(
		settings, "fightrecorder_concat_output_dir"));
	if (!restart)
		return;
	stop_observer_thread();
	recorder.idle_since = 0;
	recorder.recent = -2;
	if (!active) {
		recorder.pending_combat = false;
		stop_recording();
		stop_own_buffer();
		return;
	}
	start_observer_thread(directory);
	if (always)
		start_replaybuffer_if_active();
}

static void update_on_frontend(void *param)
{
	obs_data_t *settings = param;
	if (recorder.source) {
		apply_settings(settings);
		char *path = obs_module_config_path(config_file);
		if (!path || !obs_data_save_json_pretty_safe(settings, path,
							     "tmp", "bak"))
			obs_log(LOG_ERROR,
				"Unable to save Fight Recorder settings.");
		bfree(path);
	}
	obs_data_release(settings);
}

static void dummy_source_update(void *data, obs_data_t *settings)
{
	UNUSED_PARAMETER(data);
	obs_data_t *copy = obs_data_create();
	obs_data_apply(copy, settings);
	dummy_source_defaults(copy);
	obs_queue_task(OBS_TASK_UI, update_on_frontend, copy, false);
}

static const char *dummy_source_name(void *data)
{
	UNUSED_PARAMETER(data);
	return obs_module_text("Name");
}

static void *dummy_source_create(obs_data_t *settings, obs_source_t *source)
{
	UNUSED_PARAMETER(settings);
	return source;
}

static void dummy_source_destroy(void *data)
{
	UNUSED_PARAMETER(data);
}

static obs_properties_t *properties(void *data)
{
	obs_properties_t *props = dummy_source_properties(data);
	char text[160];
	if (!recorder.active)
		snprintf(text, sizeof(text), "Fight Recorder is off.");
	else if (recorder.recent < 0)
		snprintf(text, sizeof(text),
			 "Waiting for the EVE game logs folder.");
	else
		snprintf(text, sizeof(text),
			 "Watching %d recent game logs. Replay buffer is %s.",
			 recorder.recent,
			 obs_frontend_replay_buffer_active() ? "on" : "off");
	obs_properties_add_text(props, "fightrecorder_status", text,
				OBS_TEXT_INFO);
	return props;
}

static void open_fightrecorder_settings(void *data)
{
	UNUSED_PARAMETER(data);
	if (recorder.source)
		obs_frontend_open_source_properties(recorder.source);
}

static void on_obs_frontend_event_finished_loading(void)
{
	char *folder = obs_module_config_path(NULL);
	if (folder)
		os_mkdirs(folder);
	bfree(folder);
	char *path = obs_module_config_path(config_file);
	obs_data_t *settings =
		path ? obs_data_create_from_json_file_safe(path, "bak") : NULL;
	bfree(path);
	if (!settings)
		settings = obs_data_create();
	dummy_source_defaults(settings);
	recorder.source = obs_source_create_private(source_id, "Fight Recorder",
						    settings);
	if (recorder.source) {
		recorder.merges = os_task_queue_create();
		obs_frontend_add_tools_menu_item(
			"Fight Recorder", open_fightrecorder_settings, NULL);
		apply_settings(settings);
	}
	obs_data_release(settings);
}

static void shutdown_recorder(void)
{
	stop_observer_thread();
	if (recorder.merges)
		os_task_queue_destroy(recorder.merges);
	free_tuple(recorder.clips);
	bfree(recorder.output);
	obs_source_release(recorder.source);
	memset(&recorder, 0, sizeof(recorder));
}

static bool registered;

static void source_defaults_frontend_event_cb(enum obs_frontend_event event,
					      void *data)
{
	UNUSED_PARAMETER(data);
	if (event == OBS_FRONTEND_EVENT_FINISHED_LOADING && !recorder.source) {
		on_obs_frontend_event_finished_loading();
		return;
	}
	if (event == OBS_FRONTEND_EVENT_EXIT) {
		obs_frontend_remove_event_callback(
			source_defaults_frontend_event_cb, NULL);
		registered = false;
		shutdown_recorder();
		return;
	}
	if (!recorder.source)
		return;
	switch (event) {
	case OBS_FRONTEND_EVENT_RECORDING_STARTING:
		// OBS announces STARTING synchronously on the frontend thread.
		// A later manual start after a failed request is not ours.
		if (recorder.started_recording && !recorder.requesting) {
			recorder.started_recording = recorder.confirmed = false;
			finish_tuple();
		}
		recorder.starting = true;
		recorder.start_deadline = now_ms() + 15000;
		break;
	case OBS_FRONTEND_EVENT_RECORDING_STARTED:
		recorder.starting = false;
		recorder.confirmed = recorder.started_recording;
		if (recorder.confirmed && recorder.clips &&
		    !recorder.clips->first_recording)
			recorder.clips->first_recording =
				obs_frontend_get_last_recording();
		if (!recorder.active)
			stop_recording();
		break;
	case OBS_FRONTEND_EVENT_RECORDING_STOPPING:
		recorder.stopping = true;
		break;
	case OBS_FRONTEND_EVENT_RECORDING_STOPPED:
		recorder.starting = false;
		if (recorder.started_recording && recorder.confirmed &&
		    recorder.clips) {
			recorder.clips->recording =
				obs_frontend_get_last_recording();
			const char *first = recorder.clips->first_recording;
			const char *last = recorder.clips->recording;
			if (!first || !*first || !last || strcmp(first, last)) {
				// With OBS file splitting, last is only the final segment.
				obs_log(LOG_WARNING,
					"Recording path changed or unavailable. Skipped merge and kept all clips.");
				free_tuple(recorder.clips);
				recorder.clips = NULL;
				recorder.awaiting_replay = false;
			} else if (!recorder.awaiting_replay) {
				finish_tuple();
			}
		} else if (recorder.started_recording) {
			finish_tuple();
		}
		recorder.started_recording = recorder.confirmed =
			recorder.stopping = false;
		break;
	case OBS_FRONTEND_EVENT_REPLAY_BUFFER_STARTED:
		recorder.own_buffer = recorder.starting_buffer;
		recorder.starting_buffer = false;
		if (!recorder.active)
			stop_own_buffer();
		break;
	case OBS_FRONTEND_EVENT_REPLAY_BUFFER_STOPPED:
		recorder.starting_buffer = recorder.own_buffer = false;
		break;
#if LIBOBS_API_MAJOR_VER >= 33
	case OBS_FRONTEND_EVENT_REPLAY_BUFFER_SAVING:
		if (recorder.replay_busy && recorder.awaiting_replay)
			finish_tuple(); // ambiguous concurrent manual save
		recorder.replay_busy = true;
		recorder.replay_deadline = now_ms() + 30000;
		break;
#endif
	case OBS_FRONTEND_EVENT_REPLAY_BUFFER_SAVED:
		recorder.replay_busy = false;
		if (recorder.awaiting_replay && recorder.clips) {
			recorder.awaiting_replay = false;
			recorder.clips->replay = obs_frontend_get_last_replay();
			if (recorder.clips->recording)
				finish_tuple();
		}
		break;
	case OBS_FRONTEND_EVENT_PROFILE_CHANGED:
		if (recorder.always)
			start_replaybuffer_if_active();
		break;
	default:
		break;
	}
}

bool obs_module_load(void)
{
	struct obs_source_info info = {
		.id = source_id,
		.type = OBS_SOURCE_TYPE_FILTER,
		.output_flags = OBS_SOURCE_CAP_DISABLED,
		.get_name = dummy_source_name,
		.create = dummy_source_create,
		.update = dummy_source_update,
		.destroy = dummy_source_destroy,
		.get_defaults = dummy_source_defaults,
		.get_properties = properties,
	};
	obs_register_source(&info);
	obs_frontend_add_event_callback(source_defaults_frontend_event_cb,
					NULL);
	registered = true;
	obs_log(LOG_INFO, "Loaded version %s", PLUGIN_VERSION);
	return true;
}

void obs_module_unload(void)
{
	if (registered) {
		obs_frontend_remove_event_callback(
			source_defaults_frontend_event_cb, NULL);
		registered = false;
		shutdown_recorder();
	}
}
