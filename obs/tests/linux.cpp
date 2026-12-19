// SPDX-License-Identifier: GPL-2.0-or-later
#include "capture.hpp"
#include "gamelogs.hpp"
#include "merge.hpp"

#include <QCoreApplication>
#include <QDateTime>
#include <QDir>
#include <QFile>
#include <QProcess>
#include <QRandomGenerator>
#include <QTemporaryDir>
#include <iostream>
#include <stdexcept>

using namespace fight;

// Keep checks active in release builds too.
#define CHECK(expr)                                                       \
	do {                                                              \
		if (!(expr))                                              \
			throw std::runtime_error(QString("line %1: %2")   \
							 .arg(__LINE__)   \
							 .arg(#expr)      \
							 .toStdString()); \
	} while (0)

static void testCapture()
{
	using Action = Capture::Action;
	Capture fight;
	CHECK(!fight.started()); // manual recording
	CHECK(fight.tick(0, 120000, true, true, true) == Action::None);
	CHECK(fight.tick(180000, 120000, true, false, true) == Action::None);
	CHECK(!fight.stopped());
	CHECK(fight.tick(200000, 120000, false, true, false) == Action::None);
	CHECK(fight.tick(200001, 120000, true, true, false) == Action::Start);
	CHECK(fight.tick(200002, 120000, true, true, false) == Action::None);
	CHECK(fight.started());
	CHECK(!fight.started());
	CHECK(fight.tick(300000, 120000, true, true, true) == Action::None);
	CHECK(fight.tick(419999, 120000, true, false, true) == Action::None);
	CHECK(fight.tick(420000, 120000, true, false, true) == Action::Stop);
	CHECK(fight.tick(420001, 120000, true, false, true) == Action::None);
	CHECK(fight.tick(420002, 120000, true, true, true) == Action::None);
	CHECK(fight.stopped());
	CHECK(fight.tick(420003, 120000, true, false, false) == Action::Start);
	CHECK(fight.started());
	CHECK(fight.tick(420004, 120000, false, false, true) == Action::Stop);
	CHECK(fight.stopped());
	CHECK(fight.tick(500000, 120000, true, true, false) == Action::Start);
	CHECK(fight.tick(515000, 120000, true, false, false) ==
	      Action::StartFailed);
	CHECK(!fight.started());
	CHECK(!fight.stopped());
	CHECK(!fight.active());
}

static void writeFile(const QString &path, const QByteArray &bytes,
		      QIODevice::OpenMode mode = QIODevice::Append)
{
	QFile file(path);
	CHECK(file.open(QIODevice::WriteOnly | mode));
	CHECK(file.write(bytes) == bytes.size());
}

static void testLogs()
{
	QTemporaryDir dir;
	CHECK(dir.isValid());
	const auto first = dir.filePath("Pilot 1.txt");
	const auto second = dir.filePath("한글.TXT");
	const auto stale = dir.filePath("inactive.txt");
	writeFile(first, "(combat) historical\r\n");
	writeFile(stale, "(combat) historical\r\n");
	QFile file(stale);
	CHECK(file.open(QIODevice::ReadWrite));
	CHECK(file.setFileTime(QDateTime::currentDateTime().addDays(-2),
			       QFileDevice::FileModificationTime));
	file.close();

	GameLogs logs;
	logs.setDirectory(dir.path());
	CHECK(logs.available());
	CHECK(logs.recentCount() == 1);
	CHECK(!logs.poll());
	writeFile(first, "harmless");
	writeFile(stale, "back online");
	writeFile(dir.filePath("ignored.log"), "combat");
	CHECK(QDir().mkdir(dir.filePath("not-a-file.txt")));
	CHECK(!logs.poll());
	CHECK(logs.recentCount() == 2);

	writeFile(second, "[time] (combat) first write\r\n");
	CHECK(logs.poll());
	CHECK(!logs.poll());
	writeFile(second, "quiet");
	CHECK(!logs.poll());
	writeFile(second, "has applied bon");
	writeFile(first, "uses to");
	CHECK(!logs.poll());
	writeFile(second, "uses to fleet\n");
	CHECK(logs.poll());
	writeFile(second, "more text");
	CHECK(!logs.poll());

	writeFile(first, "combat", QIODevice::Truncate);
	CHECK(logs.poll());
	writeFile(first, "quiet");
	CHECK(!logs.poll());
	writeFile(first, "combat plus a long replacement line",
		  QIODevice::Truncate);
	CHECK(logs.poll());
	writeFile(first, "unchanged suffix");
	CHECK(!logs.poll());
	const auto replacement = dir.filePath("next");
	writeFile(replacement, "(combat) another session");
	CHECK(QFile::remove(first));
	CHECK(QFile::rename(replacement, first));
	CHECK(logs.poll());
	CHECK(QFile::remove(first));
	CHECK(QFile::link(stale, first));
	CHECK(!logs.poll());

	writeFile(second, QByteArray(65533, ' ') + "combat");
	CHECK(logs.poll());
	writeFile(second, QByteArray("c\0o\0m\0b\0a\0t\0", 12));
	CHECK(logs.poll());
	logs.setDirectory(dir.path());
	CHECK(!logs.poll());
	logs.setDirectory({});
	writeFile(second, "has applied bonuses to");
	CHECK(!logs.poll());
	logs.setDirectory(dir.filePath("missing"));
	CHECK(!logs.available());
	CHECK(!logs.poll());
	CHECK(QDir().mkdir(dir.filePath("missing")));
	const auto late = dir.filePath("missing/late.txt");
	writeFile(late, "combat");
	CHECK(logs.poll());
	CHECK(logs.available());
	const auto renamed = dir.filePath("missing/renamed.txt");
	CHECK(QFile::rename(late, renamed));
	CHECK(!logs.poll());
	writeFile(renamed, QByteArray(600000, ' ') + "combat");
	CHECK(!logs.poll());
	CHECK(logs.poll());
	CHECK(!logs.poll());
}

static void makeClip(const QString &path, char level, int width = 160)
{
	// OBS Flatpak ships FFmpeg without the lavfi input device.
	QTemporaryDir dir;
	CHECK(dir.isValid());
	const auto video = dir.filePath("video.raw");
	const auto audio = dir.filePath("audio.raw");
	QByteArray frames;
	for (int i = 0; i < 24; ++i)
		frames += QByteArray(width * 120, static_cast<char>(level + i));
	writeFile(video, frames);
	writeFile(audio, QByteArray(48000 * 2, 0));
	const QStringList args = {
		"-nostdin",   "-v",          "error",
		"-f",         "rawvideo",    "-pixel_format",
		"gray",       "-video_size", QString::number(width) + "x120",
		"-framerate", "24",          "-i",
		video,        "-f",          "s16le",
		"-ar",        "48000",       "-ac",
		"1",          "-i",          audio,
		"-map",       "0",           "-map",
		"1",          "-map",        "1",
		"-c:v",       "ffv1",        "-c:a",
		"pcm_s16le",  path};
	CHECK(QProcess::execute("ffmpeg", args) == 0);
}

static QByteArray packetList(const QString &path, const QString &stream)
{
	QProcess inspect;
	inspect.start("ffprobe",
		      {"-v", "error", "-select_streams", stream,
		       "-show_packets", "-show_entries", "packet=pts,data_hash",
		       "-show_data_hash", "sha256", "-of", "csv=p=0", path});
	CHECK(inspect.waitForFinished() && inspect.exitCode() == 0);
	const auto data = inspect.readAllStandardOutput();
	CHECK(data.contains("SHA256:"));
	return data;
}

static void testAudioOverlap()
{
	QTemporaryDir work;
	CHECK(work.isValid());
	const auto raw = work.filePath("raw.mkv");
	const auto replay = work.filePath("replay.mkv");
	const auto mic = work.filePath("mic.raw");
	makeClip(raw, 20);
	// Leave the desktop silent. Only the microphone identifies the cut.
	QRandomGenerator random(42);
	QByteArray samples(48000 * 2, 0);
	for (auto &byte : samples)
		byte = static_cast<char>(random.generate() & 255);
	writeFile(mic, samples);
	QStringList encode = {"-nostdin", "-v", "error", "-i", raw};
	encode << "-f" << "s16le" << "-ar" << "48000" << "-ac" << "1" << "-i"
	       << mic;
	encode << "-map" << "0:v" << "-map" << "0:a:0" << "-map" << "1";
	encode << "-c:v" << "copy" << "-c:a" << "aac" << "-bsf:a"
	       << "setts=ts=TS-STARTPTS";
	CHECK(QProcess::execute("ffmpeg", encode << replay) == 0);

	// Recreate OBS resetting each clock. The video keyframe is at 500 ms,
	// but the first shared AAC packet can fall on either side of it.
	for (int count : {22, 24}) {
		const auto main =
			work.filePath(QString("main%1.mkv").arg(count));
		const QString suffix =
			"noise=amount=0:drop=lt(n\\,%1),setts=ts=TS-STARTPTS";
		CHECK(QProcess::execute("ffmpeg",
					{"-nostdin", "-v", "error", "-i",
					 replay, "-map", "0", "-c", "copy",
					 "-bsf:v", suffix.arg(12), "-bsf:a",
					 suffix.arg(count), main}) == 0);
		std::atomic_bool cancelled = false;
		const auto result =
			merge({replay, main, {}, false, true}, cancelled);
		CHECK(result.error.isEmpty());
		for (const auto &stream : {"v:0", "a:0", "a:1"})
			CHECK(packetList(result.output, stream) ==
			      packetList(replay, stream));
	}
}

static void testMerge()
{
	QTemporaryDir work;
	CHECK(work.isValid());
	Clips clips = {work.filePath("Replay ' A.mkv"),
		       work.filePath("second 한글.mkv"),
		       {},
		       false};
	std::atomic_bool cancelled = false;
	makeClip(clips.replay, 20);
	makeClip(clips.recording, 110);
	const auto result = merge(clips, cancelled);
	if (!result.error.isEmpty())
		std::cerr << result.error.toStdString() << '\n';
	CHECK(result.error.isEmpty());
	CHECK(result.output == work.filePath("Fight second 한글.mkv"));
	CHECK(QFileInfo::exists(result.output));
	CHECK(QFileInfo::exists(clips.replay));
	CHECK(QFileInfo::exists(clips.recording));
	// The first output already contains the second clip. With a
	// shared encoder, adding it again must not duplicate any frames.
	const auto target = work.filePath("overlap");
	CHECK(QDir().mkdir(target));
	const auto overlap =
		merge({result.output, clips.recording, target, false, true},
		      cancelled);
	CHECK(overlap.error.isEmpty());
	QProcess inspect;
	inspect.start("ffprobe", {"-v", "error", "-select_streams", "v:0",
				  "-count_packets", "-show_entries",
				  "stream=nb_read_packets", "-of", "csv=p=0",
				  overlap.output});
	CHECK(inspect.waitForFinished() && inspect.exitCode() == 0);
	CHECK(inspect.readAllStandardOutput().trimmed() == "48");

	clips.removeOriginals = true;
	CHECK(merge(clips, cancelled).output.isEmpty()); // never overwrite
	clips.directory = work.filePath("output");
	CHECK(merge(clips, cancelled).output.isEmpty()); // invalid output folder
	CHECK(QDir().mkdir(clips.directory));
	cancelled = true;
	CHECK(merge(clips, cancelled).output.isEmpty());
	cancelled = false;
	Clips bad = clips;
	bad.recording = work.filePath("mismatch.mkv");
	makeClip(bad.recording, 110, 80);
	CHECK(merge(bad, cancelled).output.isEmpty());
	CHECK(QFileInfo::exists(bad.recording));
	writeFile(bad.recording, "not a video", QIODevice::Truncate);
	CHECK(merge(bad, cancelled).output.isEmpty());
	CHECK(QFileInfo::exists(bad.recording));
	bad.recording = clips.replay;
	CHECK(merge(bad, cancelled).output.isEmpty());
	CHECK(QFileInfo::exists(clips.replay));
	CHECK(QFileInfo::exists(clips.recording));

	const auto cleanup = merge(clips, cancelled);
	if (!cleanup.error.isEmpty())
		std::cerr << cleanup.error.toStdString() << '\n';
	CHECK(cleanup.output == work.filePath("output/Fight second 한글.mkv"));
	CHECK(QFileInfo::exists(cleanup.output));
	CHECK(!QFileInfo::exists(clips.replay));
	CHECK(!QFileInfo::exists(clips.recording));
}

int main(int argc, char **argv)
{
	QCoreApplication app(argc, argv);
	try {
		testCapture();
		std::cout << "Capture ownership and grace period passed\n";
		testLogs();
		std::cout << "Game logs passed\n";
		testAudioOverlap();
		std::cout << "AAC packet and timestamp alignment passed\n";
		testMerge();
		std::cout << "Merge and cleanup passed\n";
		return 0;
	} catch (const std::exception &failure) {
		std::cerr << failure.what() << '\n';
		return 1;
	}
}
