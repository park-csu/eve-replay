// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2024-2025, Jesse Swale
#include "properties.h"

static bool concat_property_modified(obs_properties_t *properties,
				     obs_property_t *property,
				     obs_data_t *settings)
{
	UNUSED_PARAMETER(property);
	bool enabled = obs_data_get_bool(settings, "fightrecorder_concat");
	obs_property_set_enabled(
		obs_properties_get(properties,
				   "fightrecorder_delete_after_concat"),
		enabled);
	obs_property_set_enabled(
		obs_properties_get(properties,
				   "fightrecorder_concat_output_dir"),
		enabled);
	if (!enabled)
		obs_data_set_bool(settings, "fightrecorder_delete_after_concat",
				  false);
	return true;
}

obs_properties_t *dummy_source_properties(void *data)
{
	UNUSED_PARAMETER(data);
	obs_properties_t *props = obs_properties_create();
	obs_properties_set_flags(props, OBS_PROPERTIES_DEFER_UPDATE);

	obs_properties_t *main = obs_properties_create();
	obs_properties_add_bool(main, "fightrecorder_active",
				"Enable Fight Recorder");
	obs_properties_add_path(main, "fightrecorder_logs_dir", "EVE game logs",
				OBS_PATH_DIRECTORY, NULL, NULL);
	obs_properties_add_int(main, "fightrecorder_grace_period",
			       "Seconds after last combat event", 10, 99999, 1);
	obs_properties_add_group(props, "Main", "Combat recording",
				 OBS_GROUP_NORMAL, main);

	obs_properties_t *merge = obs_properties_create();
	obs_property_t *concat = obs_properties_add_bool(
		merge, "fightrecorder_concat", "Merge replay and recording");
	obs_property_set_long_description(
		concat,
		"Create a single video with the replay before the fight and the recording that follows.");
	obs_property_t *output = obs_properties_add_path(
		merge, "fightrecorder_concat_output_dir", "Output folder",
		OBS_PATH_DIRECTORY, NULL, NULL);
#ifdef __linux__
	obs_property_set_long_description(
		output, "Leave blank to use the OBS recording folder.");
#else
	UNUSED_PARAMETER(output);
#endif
	obs_property_t *cleanup = obs_properties_add_bool(
		merge, "fightrecorder_delete_after_concat",
		"Delete original files after merging");
	obs_property_set_long_description(
		cleanup,
		"Leave this off to keep both original files. Test your recording settings before enabling it.");
	obs_property_set_modified_callback(concat, concat_property_modified);
	obs_properties_add_group(props, "Concat", "Merged video",
				 OBS_GROUP_NORMAL, merge);

	obs_property_t *buffer = obs_properties_add_list(
		props, "fightrecorder_replay_buffer_always_on", "Replay buffer",
		OBS_COMBO_TYPE_RADIO, OBS_COMBO_FORMAT_BOOL);
	obs_property_list_add_bool(buffer, "Always on", true);
	obs_property_list_add_bool(buffer, "Start and stop with EVE clients",
				   false);
#ifdef __linux__
	obs_property_set_long_description(
		buffer,
		"Client mode checks for exefile.exe every 30 seconds and stops the buffer after five minutes without a client. Flatpak runs pgrep on the host.");
#endif
	return props;
}
