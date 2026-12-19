// SPDX-License-Identifier: GPL-2.0-or-later
// Based on obs-fightrecorder, Copyright (C) 2024-2025 Jesse Swale
#include <obs-module.h>
#include <obs-frontend-api.h>
#include <plugin-support.h>
#include <properties.h>

#include "capture.hpp"
#include "gamelogs.hpp"
#include "merge.hpp"

#include <QCoreApplication>
#include <QDateTime>
#include <QDir>
#include <QFileInfo>
#include <QProcess>
#include <QThreadPool>
#include <QTimer>
#include <algorithm>
#include <optional>
#include <utility>
#include <unistd.h>

OBS_DECLARE_MODULE()
OBS_MODULE_USE_DEFAULT_LOCALE(PLUGIN_NAME, "en-US")
OBS_MODULE_AUTHOR("Jesse Swale and contributors")

const char *obs_module_name(void)
{
	return "EVE Fight Recorder";
}

const char *obs_module_description(void)
{
	return "Save a replay and record EVE Online combat from game log events.";
}

namespace {

using namespace fight;

constexpr auto sourceId = "fightrecorder-source";

QString takeString(char *value)
{
	const QString text = QString::fromUtf8(value);
	bfree(value);
	return text;
}

void defaults(obs_data_t *data)
{
	obs_data_set_default_bool(data, "fightrecorder_active", true);
	obs_data_set_default_string(data, "fightrecorder_logs_dir",
				    qUtf8Printable(defaultLogDirectory()));
	obs_data_set_default_int(data, "fightrecorder_grace_period", 120);
	obs_data_set_default_bool(data, "fightrecorder_replay_buffer_always_on",
				  true);
	obs_data_set_default_bool(data, "fightrecorder_concat", true);
	obs_data_set_default_string(data, "fightrecorder_concat_output_dir",
				    "");
	obs_data_set_default_bool(data, "fightrecorder_delete_after_concat",
				  false);
}

struct Settings {
	QString logs;
	QString output;
	qint64 grace = 120000;
	bool enabled = false;
	bool always = true;
	bool concat = true;
	bool cleanup = false;

	explicit Settings(obs_data_t *data)
	{
		logs = QString::fromUtf8(
			obs_data_get_string(data, "fightrecorder_logs_dir"));
		output = QString::fromUtf8(obs_data_get_string(
			data, "fightrecorder_concat_output_dir"));
		grace = std::clamp(obs_data_get_int(
					   data, "fightrecorder_grace_period"),
				   10LL, 99999LL) *
			1000;
		enabled = obs_data_get_bool(data, "fightrecorder_active");
		always = obs_data_get_bool(
			data, "fightrecorder_replay_buffer_always_on");
		concat = obs_data_get_bool(data, "fightrecorder_concat");
		cleanup = obs_data_get_bool(
			data, "fightrecorder_delete_after_concat");
	}
};

class Plugin final : public QObject {
public:
	Plugin();
	~Plugin() override;
	void configure(const Settings &next);
	void eventReceived(enum obs_frontend_event event);
	void openSettings() { obs_frontend_open_source_properties(source); }
	void save(obs_data_t *data) const;
	QString status() const;

private:
	void tick();
	void startBuffer();
	void stopBuffer();
	void checkClients();
	void beginCapture();
	void saveReplay();
	void finishCapture();
	void submit();

	obs_source_t *source = nullptr;
	QString config;
	std::optional<Settings> settings;
	QElapsedTimer clock;
	QTimer timer;
	GameLogs logs;
	Capture capture;
	QProcess clients;
	qint64 nextCheck = 0;
	qint64 noClientSince = -1;
	qint64 bufferRequested = -1;
	bool ownBuffer = false;
	bool wasAvailable = false;
	bool starting = false;
	bool saving = false;
	bool waitForVideo = false;
	bool requestedSave = false;
	qint64 saveDeadline = 0;
	qint64 fightStart = 0;
	Clips clips;
	QThreadPool jobs;
	std::atomic_bool cancelled = false;
};

Plugin *plugin = nullptr;
bool registered = false;

void openSettings(void *)
{
	if (plugin)
		plugin->openSettings();
}

Plugin::Plugin()
{
	clock.start();
	jobs.setMaxThreadCount(1);
	config = takeString(obs_module_config_path("obs-fightrecorder.json"));
	if (!config.isEmpty())
		QDir().mkpath(QFileInfo(config).absolutePath());
	auto *data = config.isEmpty() ? nullptr
				      : obs_data_create_from_json_file_safe(
						qUtf8Printable(config), "bak");
	if (!data)
		data = obs_data_create();
	defaults(data);
	source = obs_source_create_private(sourceId, "Fight Recorder", data);

	connect(&timer, &QTimer::timeout, this, &Plugin::tick);
	clients.setStandardOutputFile(QProcess::nullDevice());
	connect(&clients, &QProcess::errorOccurred, this, [](QProcess::ProcessError) {
		obs_log(LOG_WARNING,
			"Cannot check for EVE clients. Select Always on for the replay buffer.");
	});
	connect(&clients, &QProcess::finished, this,
		[this](int code, QProcess::ExitStatus status) {
			if (!settings->enabled || settings->always)
				return;
			if (status != QProcess::NormalExit ||
			    (code != 0 && code != 1)) {
				obs_log(LOG_WARNING,
					"EVE client check failed. Leaving replay buffer unchanged.");
				return;
			}
			if (code == 0) {
				noClientSince = -1;
				startBuffer();
			} else if (noClientSince < 0) {
				noClientSince = clock.elapsed();
				if (ownBuffer)
					obs_log(LOG_DEBUG,
						"No EVE clients. Starting replay buffer idle timer.");
			} else if (ownBuffer &&
				   clock.elapsed() - noClientSince >= 300000 &&
				   !capture.active()) {
				obs_log(LOG_INFO,
					"No EVE clients for five minutes. Stopping replay buffer.");
				stopBuffer();
			}
		});
	configure(Settings(data));
	obs_data_release(data);
	obs_frontend_add_tools_menu_item("Fight Recorder", ::openSettings,
					 nullptr);
	timer.start(500);
}

Plugin::~Plugin()
{
	timer.stop();
	clients.disconnect(this);
	if (clients.state() != QProcess::NotRunning) {
		clients.kill();
		clients.waitForFinished(1000);
	}
	cancelled = true;
	jobs.clear();
	jobs.waitForDone();
	obs_source_release(source);
}

void Plugin::save(obs_data_t *data) const
{
	if (config.isEmpty() ||
	    !obs_data_save_json_pretty_safe(data, qUtf8Printable(config), "tmp",
					    "bak"))
		obs_log(LOG_ERROR, "Could not save Fight Recorder settings");
}

QString Plugin::status() const
{
	if (!settings->enabled)
		return "Fight Recorder is off.";
	if (settings->logs.isEmpty())
		return "Select the EVE Gamelogs folder.";
	if (!logs.available())
		return "Cannot read the EVE game logs folder. Retrying automatically.";
	if (capture.active())
		return "Recording a fight.";
	const int count = logs.recentCount();
	const auto files = count == 1
				   ? QString("1 recent game log")
				   : QString("%1 recent game logs").arg(count);
	return QString("Watching %1. Replay buffer is %2.")
		.arg(files, obs_frontend_replay_buffer_active() ? "on" : "off");
}

void Plugin::configure(const Settings &next)
{
	const bool reset = !settings || settings->enabled != next.enabled ||
			   settings->logs != next.logs;
	const bool bufferChange = reset || settings->always != next.always;
	settings = next;
	if (reset) {
		logs.setDirectory(next.enabled ? next.logs : QString());
		wasAvailable = logs.available();
		if (next.enabled)
			obs_log(wasAvailable ? LOG_INFO : LOG_WARNING,
				"Game logs: %s (%d recent files, %s)",
				qUtf8Printable(next.logs), logs.recentCount(),
				wasAvailable ? "watching" : "retrying");
	}
	if (bufferChange) {
		noClientSince = -1;
		nextCheck = 0;
		if (!next.enabled)
			stopBuffer();
		else if (next.always) {
			// OBS can deliver REPLAY_BUFFER_STARTED synchronously.
			// Finish registering the plugin before requesting it.
			QTimer::singleShot(0, this, [this]() {
				if (settings->enabled && settings->always)
					startBuffer();
			});
		} else if (clients.state() == QProcess::NotRunning)
			checkClients();
	}
}

void Plugin::startBuffer()
{
	if (obs_frontend_replay_buffer_active() || bufferRequested >= 0)
		return;
	auto *output = obs_frontend_get_replay_buffer_output();
	if (!output) {
		obs_log(LOG_WARNING,
			"Enable Replay Buffer in OBS Output settings for pre-combat footage.");
		return;
	}
	obs_output_release(output);
	bufferRequested = clock.elapsed();
	obs_frontend_replay_buffer_start();
}

void Plugin::stopBuffer()
{
	if (ownBuffer && obs_frontend_replay_buffer_active())
		obs_frontend_replay_buffer_stop();
	ownBuffer = false;
}

void Plugin::checkClients()
{
	nextCheck = clock.elapsed() + 30000;
	if (clients.state() != QProcess::NotRunning) {
		clients.kill();
		return;
	}
	// A terminated Proton process can retain its name until reaped.
	// Include sleeping and suspended clients, but exclude zombies.
	QStringList args = {"-x",           "-i",
			    "-u",           QString::number(getuid()),
			    "-r",           "D,R,S,T,t,I",
			    "exefile[.]exe"};
	// Flatpak's private PID namespace hides host Proton processes.
	if (QFileInfo::exists("/.flatpak-info")) {
		args.prepend("/usr/bin/pgrep");
		args.prepend("--host");
		clients.start("/usr/bin/flatpak-spawn", args);
	} else {
		clients.start("pgrep", args);
	}
}

void Plugin::tick()
{
	const auto now = clock.elapsed();
	if (settings->enabled && !settings->always && now >= nextCheck)
		checkClients();
	if (bufferRequested >= 0 && now - bufferRequested >= 15000) {
		ownBuffer = obs_frontend_replay_buffer_active();
		if (!ownBuffer)
			obs_log(LOG_WARNING,
				"OBS did not confirm the replay buffer start.");
		bufferRequested = -1;
	}
	if (waitForVideo) {
		auto *output = obs_frontend_get_recording_output();
		// Allow four successor packets to confirm a keyframe whose
		// codec headers differ between the replay and the recording.
		const bool ready = output &&
				   obs_output_get_total_frames(output) >= 5;
		obs_output_release(output);
		if (ready || now >= saveDeadline)
			saveReplay();
	}
	if (saving && now >= saveDeadline) {
		requestedSave = saving = false;
		obs_log(LOG_WARNING,
			"Replay save timed out. Keeping the recording separately.");
	}
	const bool combat = logs.poll();
	if (logs.available() != wasAvailable) {
		wasAvailable = logs.available();
		obs_log(wasAvailable ? LOG_INFO : LOG_WARNING, "%s",
			wasAvailable ? "Watching EVE game logs"
				     : "Game logs unavailable. Retrying.");
	}
	const auto action =
		capture.tick(now, settings->grace, settings->enabled, combat,
			     starting || obs_frontend_recording_active());
	switch (action) {
	case Capture::Action::Start:
		obs_log(LOG_INFO, "Combat detected. Starting recording.");
		fightStart = QDateTime::currentMSecsSinceEpoch();
		obs_frontend_recording_start();
		break;
	case Capture::Action::Stop:
		obs_log(LOG_INFO, "Stopping fight recording.");
		obs_frontend_recording_stop();
		break;
	case Capture::Action::StartFailed:
		starting = false;
		obs_log(LOG_WARNING,
			"OBS did not confirm the recording start.");
		break;
	case Capture::Action::None:
		break;
	}
}

void Plugin::beginCapture()
{
	// Do not attribute a late or manually requested replay to this fight.
	requestedSave = false;
	clips = {};
	if (saving || !obs_frontend_replay_buffer_active()) {
		obs_log(LOG_INFO,
			"Recording without a replay. The buffer is busy or inactive.");
		return;
	}
	clips.directory = settings->output;
	clips.removeOriginals = settings->cleanup;
	// A shared encoder may wait a whole keyframe interval before OBS
	// emits the first recorded frame. Let the replay cover that gap.
	auto *live = obs_frontend_get_recording_output();
	auto *buffer = obs_frontend_get_replay_buffer_output();
	auto *encoder = live ? obs_output_get_video_encoder(live) : nullptr;
	clips.sharedEncoder = encoder && buffer &&
			      encoder == obs_output_get_video_encoder(buffer);
	obs_output_release(buffer);
	obs_output_release(live);
	if (clips.sharedEncoder) {
		waitForVideo = true;
		saveDeadline = clock.elapsed() + 10000;
	} else {
		saveReplay();
	}
}

void Plugin::saveReplay()
{
	waitForVideo = false;
	if (saving || !obs_frontend_replay_buffer_active())
		return;
	requestedSave = true;
	saveDeadline = clock.elapsed() + 30000;
	obs_frontend_replay_buffer_save();
	saving = true;
}

void Plugin::finishCapture()
{
	if (waitForVideo)
		saveReplay();
	if (!settings->concat) {
		requestedSave = false;
		clips = {};
		return;
	}
	clips.recording = takeString(obs_frontend_get_last_recording());
	if (!requestedSave)
		submit();
}

void Plugin::submit()
{
	if (clips.replay.isEmpty() || clips.recording.isEmpty())
		return;
	for (const auto &path : {clips.replay, clips.recording}) {
		const QFileInfo file(path);
		if (!file.isAbsolute() || !file.isFile() ||
		    file.lastModified().toMSecsSinceEpoch() + 1000 <
			    fightStart) {
			obs_log(LOG_WARNING,
				"OBS reported an old or missing clip. Skipping merge.");
			return;
		}
	}
	clips.removeOriginals &= settings->cleanup && settings->enabled;
	jobs.start([this, pair = clips]() {
		const auto result = merge(pair, cancelled);
		if (!result.output.isEmpty())
			obs_log(LOG_INFO, "Saved merged fight: %s",
				qUtf8Printable(result.output));
		if (!result.error.isEmpty())
			obs_log(LOG_WARNING, "%s",
				qUtf8Printable(result.error));
	});
	clips = {};
}

void Plugin::eventReceived(enum obs_frontend_event event)
{
	switch (event) {
	case OBS_FRONTEND_EVENT_RECORDING_STARTING:
		starting = true;
		break;
	case OBS_FRONTEND_EVENT_RECORDING_STARTED:
		starting = false;
		if (capture.started())
			beginCapture();
		break;
	case OBS_FRONTEND_EVENT_RECORDING_STOPPING:
		capture.stopping();
		break;
	case OBS_FRONTEND_EVENT_RECORDING_STOPPED:
		starting = false;
		if (capture.stopped())
			finishCapture();
		break;
	case OBS_FRONTEND_EVENT_REPLAY_BUFFER_STARTED:
		ownBuffer = bufferRequested >= 0;
		bufferRequested = -1;
		if (!settings->enabled)
			stopBuffer();
		break;
	case OBS_FRONTEND_EVENT_REPLAY_BUFFER_STOPPED:
		ownBuffer = false;
		bufferRequested = -1;
		break;
#if LIBOBS_API_MAJOR_VER >= 33
	case OBS_FRONTEND_EVENT_REPLAY_BUFFER_SAVING:
		// An overlapping manual save makes the output ambiguous.
		if (saving)
			requestedSave = false;
		saving = true;
		saveDeadline = clock.elapsed() + 30000;
		break;
#endif
	case OBS_FRONTEND_EVENT_REPLAY_BUFFER_SAVED:
		saving = false;
		if (requestedSave) {
			requestedSave = false;
			clips.replay =
				takeString(obs_frontend_get_last_replay());
			if (!clips.recording.isEmpty())
				submit();
		}
		break;
	case OBS_FRONTEND_EVENT_PROFILE_CHANGED:
		if (settings->enabled && settings->always)
			startBuffer();
		break;
	default:
		break;
	}
}

void frontend(enum obs_frontend_event event, void *)
{
	if (event == OBS_FRONTEND_EVENT_FINISHED_LOADING && !plugin) {
		plugin = new Plugin;
	} else if (event == OBS_FRONTEND_EVENT_EXIT) {
		obs_frontend_remove_event_callback(frontend, nullptr);
		registered = false;
		delete std::exchange(plugin, nullptr);
	} else if (plugin) {
		plugin->eventReceived(event);
	}
}

void updated(void *, obs_data_t *data)
{
	// Apply changes on the frontend thread even when OBS dispatches a
	// filter update from its video thread.
	const Settings next(data);
	const QByteArray json(obs_data_get_json(data));
	QMetaObject::invokeMethod(QCoreApplication::instance(), [next, json]() {
		if (plugin) {
			plugin->configure(next);
			if (auto *copy = obs_data_create_from_json(
				    json.constData())) {
				plugin->save(copy);
				obs_data_release(copy);
			}
		}
	});
}

obs_properties_t *properties(void *data)
{
	auto *props = dummy_source_properties(data);
	if (plugin)
		obs_properties_add_text(props, "fightrecorder_status",
					qUtf8Printable(plugin->status()),
					OBS_TEXT_INFO);
	return props;
}

} // namespace

bool obs_module_load(void)
{
	struct obs_source_info info = {};
	info.id = sourceId;
	info.type = OBS_SOURCE_TYPE_FILTER;
	info.output_flags = OBS_SOURCE_CAP_DISABLED;
	info.get_name = [](void *) {
		return obs_module_text("Name");
	};
	info.create = [](obs_data_t *, obs_source_t *source) -> void * {
		return source;
	};
	info.destroy = [](void *) {
	};
	info.get_defaults = defaults;
	info.update = updated;
	info.get_properties = properties;
	obs_register_source(&info);
	obs_frontend_add_event_callback(frontend, nullptr);
	registered = true;
	obs_log(LOG_INFO, "Loaded version %s (Linux)", PLUGIN_VERSION);
	return true;
}

void obs_module_unload(void)
{
	if (registered)
		obs_frontend_remove_event_callback(frontend, nullptr);
	delete std::exchange(plugin, nullptr);
}
