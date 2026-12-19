// SPDX-License-Identifier: GPL-2.0-or-later
#include "merge.hpp"

#include <QDir>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QProcess>
#include <QTemporaryDir>
#include <cmath>
#include <sys/stat.h>

namespace fight {
namespace {

struct File {
	QString path;
	struct stat identity = {};

	bool inspect()
	{
		return !lstat(QFile::encodeName(path).constData(), &identity) &&
		       S_ISREG(identity.st_mode) && identity.st_size > 0;
	}

	bool unchanged() const
	{
		File current{path};
		return current.inspect() &&
		       identity.st_ino == current.identity.st_ino &&
		       identity.st_dev == current.identity.st_dev &&
		       identity.st_size == current.identity.st_size &&
		       identity.st_mtim.tv_sec ==
			       current.identity.st_mtim.tv_sec &&
		       identity.st_mtim.tv_nsec ==
			       current.identity.st_mtim.tv_nsec;
	}
};

struct Video {
	double seconds = 0;
	QJsonArray streams;
	QList<qint64> packets;
	qsizetype videoIndex = -1;
};

bool run(const QString &program, const QStringList &args,
	 const std::atomic_bool &cancelled, QString &error,
	 QByteArray *output = nullptr)
{
	if (cancelled) {
		error = "Merge cancelled at shutdown";
		return false;
	}
	QProcess process;
	process.setStandardInputFile(QProcess::nullDevice());
	process.start(program, args);
	if (!process.waitForStarted(5000)) {
		error = program + ": " + process.errorString();
		return false;
	}
	while (process.state() != QProcess::NotRunning) {
		if (cancelled) {
			process.kill();
			process.waitForFinished();
			error = "Merge cancelled at shutdown";
			return false;
		}
		process.waitForFinished(250);
	}
	const auto errors = process.readAllStandardError().trimmed();
	if (process.exitStatus() != QProcess::NormalExit ||
	    process.exitCode() || !errors.isEmpty()) {
		error = program +
			" failed: " + QString::fromUtf8(errors.left(512));
		return false;
	}
	if (output)
		*output = process.readAllStandardOutput();
	return true;
}

bool probe(const QString &path, bool count, const std::atomic_bool &cancelled,
	   Video &video, QString &error)
{
	QStringList args = {
		"-v",
		"error",
		"-protocol_whitelist",
		"file",
		"-of",
		"json",
		"-show_entries",
		"format=duration:stream=codec_type,codec_name,width,height,channels,sample_rate,nb_read_packets"};
	if (count)
		args << "-count_packets";
	QByteArray json;
	if (!run("ffprobe", args << path, cancelled, error, &json))
		return false;
	const auto data = QJsonDocument::fromJson(json).object();
	video.seconds =
		data["format"].toObject()["duration"].toString().toDouble();
	for (auto stream : data["streams"].toArray()) {
		auto spec = stream.toObject();
		if (video.videoIndex == -1 &&
		    spec["codec_type"].toString() == "video")
			video.videoIndex = video.streams.size();
		video.packets.append(
			spec.take("nb_read_packets").toString().toLongLong());
		video.streams.append(spec);
	}
	if (video.videoIndex == -1 || !std::isfinite(video.seconds) ||
	    video.seconds <= 0) {
		error = "Missing video stream or duration in " + path;
		return false;
	}
	return true;
}

using Packets = QList<QJsonArray>;

qsizetype aacTracks(const Video &clip)
{
	// OBS writes synchronized, individually encoded AAC tracks after video.
	if (clip.videoIndex != 0 || clip.streams.size() < 2)
		return 0;
	const auto rate =
		clip.streams.at(1).toObject().value("sample_rate").toString();
	if (rate.isEmpty())
		return 0;
	for (qsizetype i = 1; i < clip.streams.size(); ++i) {
		const auto spec = clip.streams.at(i).toObject();
		if (spec["codec_name"].toString() != "aac" ||
		    spec["sample_rate"].toString() != rate)
			return 0;
	}
	return clip.streams.size() - 1;
}

bool readPackets(const QString &path, bool head, qsizetype audio,
		 const std::atomic_bool &cancelled, Packets &tracks,
		 QString &error)
{
	QStringList args = {"-v",
			    "error",
			    "-protocol_whitelist",
			    "file",
			    "-of",
			    "json",
			    "-show_packets",
			    "-show_entries",
			    "packet=stream_index,pts_time,flags,data_hash",
			    "-show_data_hash",
			    "sha256"};
	if (!audio)
		args << "-select_streams" << "v:0";
	if (head)
		args << "-read_intervals"
		     << QString("%+#%1").arg(240 * (1 + 2 * audio));
	QByteArray json;
	if (!run("ffprobe", args << path, cancelled, error, &json))
		return false;
	const auto packets =
		QJsonDocument::fromJson(json).object()["packets"].toArray();
	tracks.resize(1 + audio);
	for (const auto &packet : packets) {
		const int i =
			audio ? packet.toObject()["stream_index"].toInt(-1) : 0;
		if (i >= 0 && i < tracks.size())
			tracks[i].append(packet);
	}
	if (tracks.first().isEmpty()) {
		error = "Could not inspect encoded video packets";
		return false;
	}
	return true;
}

double pts(const QJsonValue &packet)
{
	bool ok;
	const double time =
		packet.toObject()["pts_time"].toString().toDouble(&ok);
	return ok ? time : qQNaN();
}

bool matches(const QJsonArray &a, const QJsonArray &b, qsizetype cut,
	     double offset, qsizetype skip = 0)
{
	if (a.size() - cut > b.size())
		return false;
	for (auto j = cut + skip; j < a.size(); ++j) {
		const auto packet = a.at(j);
		const auto other = b.at(j - cut);
		const auto hash = packet.toObject()["data_hash"].toString();
		const double delta = pts(packet) - pts(other);
		if (hash.isEmpty() ||
		    hash != other.toObject()["data_hash"].toString() ||
		    !std::isfinite(delta) || std::abs(delta - offset) > 0.002)
			return false;
	}
	return true;
}

struct AudioCut {
	qsizetype packets = 0;
	double seconds = 0;
};

// The two OBS outputs reset their AAC clocks independently of the keyframe.
// Require a unique packet boundary common to all tracks, so a silent track
// can use the other's alignment. Fall back to the video clock if ambiguous.
AudioCut audioOverlap(const Packets &before, const Packets &after, double video)
{
	AudioCut result;
	if (before.size() < 2 || after[1].isEmpty())
		return result;
	const auto &replay = before[1];
	for (auto i = replay.size() - 4;
	     i > 0 && replay.size() - i <= after[1].size(); --i) {
		const double offset = pts(replay.at(i)) - pts(after[1].first());
		if (!std::isfinite(offset) || std::abs(offset - video) > 0.050)
			continue;
		qsizetype k = 1;
		for (; k < before.size(); ++k)
			if (before[k].size() - i < 4 ||
			    !matches(before[k], after[k], i, offset))
				break;
		if (k != before.size())
			continue;
		if (result.packets)
			return {};
		result = {i, offset};
	}
	return result;
}

// When OBS shares one encoder, the recording starts on a keyframe that
// also occurs near the end of the replay. Match the actual packets instead
// of estimating the boundary from wall time, file sizes or frame rate.
qsizetype overlapStart(const QJsonArray &replay, const QJsonArray &recording)
{
	const auto first = recording.first().toObject();
	const auto key = first["data_hash"].toString();
	if (key.isEmpty() || !first["flags"].toString().contains('K'))
		return -1;
	for (auto i = replay.size() - 1;
	     i >= 0 && replay.size() - i <= recording.size(); --i) {
		const auto frame = replay.at(i).toObject();
		if (!frame["flags"].toString().contains('K'))
			continue;
		// x264 may prepend encoder metadata to the first keyframe of
		// the new file. In that case require at least four matching
		// successor packets and check the entire overlapping sequence.
		if (frame["data_hash"].toString() != key &&
		    replay.size() - i < 5)
			continue;
		const double offset =
			pts(replay.at(i)) - pts(recording.first());
		if (std::isfinite(offset) &&
		    matches(replay, recording, i, offset, 1))
			return i;
	}
	return -1;
}

} // namespace

MergeResult merge(const Clips &clips, const std::atomic_bool &cancelled)
{
	File replay{clips.replay}, recording{clips.recording};
	if (!replay.inspect() || !recording.inspect() ||
	    (replay.identity.st_dev == recording.identity.st_dev &&
	     replay.identity.st_ino == recording.identity.st_ino))
		return {{}, "Expected two different, complete OBS clips"};

	const QFileInfo file(recording.path);
	const QDir dir = clips.directory.isEmpty() ? file.absoluteDir()
						   : QDir(clips.directory);
	const QString name = "Fight " + file.fileName();
	const QString output = dir.absoluteFilePath(name);
	if (QFileInfo::exists(output))
		return {{}, "Keeping existing file " + output};

	Video first, second, result;
	QString error;
	const bool count = clips.removeOriginals;
	if (!probe(replay.path, count, cancelled, first, error) ||
	    !probe(recording.path, count, cancelled, second, error))
		return {{}, error};
	if (first.streams != second.streams)
		return {{}, "Replay and recording streams differ"};

	// Use fixed relative entries. No OBS filename is interpreted as a
	// command or an ffconcat directive, even if it contains quotes.
	QTemporaryDir work(dir.absoluteFilePath(".fightrecorder-XXXXXX"));
	if (!work.isValid())
		return {{}, "Cannot write to " + dir.absolutePath()};
	QString prefix = QFileInfo(replay.path).absoluteFilePath();
	QByteArray duration;
	QStringList audioShift;
	bool verifiedBoundary = !clips.sharedEncoder;
	if (clips.sharedEncoder) {
		const auto audio =
			file.suffix().toLower() == "mkv" ? aacTracks(first) : 0;
		Packets before, after;
		if (!readPackets(replay.path, false, audio, cancelled, before,
				 error) ||
		    !readPackets(recording.path, true, audio, cancelled, after,
				 error))
			return {{}, error};
		const auto cut = overlapStart(before.first(), after.first());
		verifiedBoundary = cut >= 0;
		if (cut == 0) {
			// Both outputs started on the same keyframe.
			prefix.clear();
			first.seconds = 0;
			first.packets.fill(0);
		} else if (cut > 0) {
			const auto seconds =
				pts(before[0].at(cut)) - pts(before[0].first());
			if (!std::isfinite(seconds) || seconds <= 0 ||
			    seconds > first.seconds)
				return {{},
					"Invalid timestamp at the replay boundary"};
			duration = QByteArray::number(seconds, 'f', 6);
			prefix = work.filePath("prefix." + file.suffix());
			QStringList trim = {"-nostdin",  "-n",
					    "-v",        "error",
					    "-xerror",   "-protocol_whitelist",
					    "file",      "-i",
					    replay.path, "-map",
					    "0",         "-c",
					    "copy"};
			const auto sound = audioOverlap(before, after, seconds);
			if (sound.packets) {
				// -frames:v/-t stop every stream together. Drop just the
				// overlapping packets of each stream, without re-encoding.
				const QString drop =
					"noise=amount=0:drop=gte(n\\,%1)";
				trim << "-bsf:v" << drop.arg(cut) << "-bsf:a"
				     << drop.arg(sound.packets);
				// ffconcat offsets every stream by the video duration.
				// Restore the independent AAC clock for the second clip.
				const double shift = sound.seconds - seconds;
				if (std::abs(shift) > 0.0001) {
					const QString adjust =
						"setts=ts=TS+gte(N\\,%1)*(%2)/TB";
					audioShift << "-bsf:a"
						   << adjust.arg(sound.packets)
							      .arg(shift, 0,
								   'f', 6);
				}
			} else {
				// B-frames can have different decode and presentation times.
				trim << "-frames:v" << QString::number(cut)
				     << "-t" << QString::fromLatin1(duration);
			}
			if (!run("ffmpeg", trim << prefix, cancelled, error))
				return {{}, error};
			Video trimmed;
			if (!probe(prefix, true, cancelled, trimmed, error))
				return {{}, error};
			if (trimmed.streams != first.streams ||
			    trimmed.packets[trimmed.videoIndex] != cut ||
			    std::abs(trimmed.seconds - seconds) > 0.5)
				return {{},
					"Replay trim did not preserve the expected streams and frame count"};
			if (sound.packets)
				for (qsizetype k = 1;
				     k < trimmed.packets.size(); ++k)
					if (trimmed.packets[k] != sound.packets)
						return {{},
							"Unexpected audio packet count after trimming"};
			first = trimmed;
			first.seconds = seconds;
		}
	}

	QFile manifest(work.filePath("clips.ffconcat"));
	QByteArray contents("ffconcat version 1.0\n");
	if (!prefix.isEmpty()) {
		if (!QFile::link(prefix, work.filePath("replay")))
			return {{}, "Could not prepare the replay"};
		contents += "file replay\n";
		if (!duration.isEmpty())
			contents += "duration " + duration + "\n";
	}
	contents += "file recording\n";
	if (!QFile::link(file.absoluteFilePath(), work.filePath("recording")) ||
	    !manifest.open(QIODevice::WriteOnly) ||
	    manifest.write(contents) != contents.size() || !manifest.flush())
		return {{}, "Could not prepare the local FFmpeg playlist"};
	manifest.close();

	const QString temp = work.filePath(name);
	QStringList concat = {"-nostdin", "-n", "-v", "error", "-xerror"};
	concat << "-f" << "concat" << "-safe" << "1" << "-protocol_whitelist"
	       << "file" << "-i" << manifest.fileName() << "-map" << "0" << "-c"
	       << "copy";
	if (!run("ffmpeg", concat << audioShift << temp, cancelled, error) ||
	    !probe(temp, count, cancelled, result, error))
		return {{}, error};
	if (result.streams != first.streams ||
	    std::abs(result.seconds - first.seconds - second.seconds) > 0.5)
		return {{},
			"Merged stream layout or duration did not match the inputs"};
	if (count) {
		for (qsizetype i = 0; i < result.packets.size(); ++i)
			if ((!prefix.isEmpty() && first.packets[i] <= 0) ||
			    second.packets[i] <= 0 ||
			    result.packets[i] !=
				    first.packets[i] + second.packets[i])
				return {{},
					"Merged packet counts did not match the inputs"};
	}

	// Publish only a verified file, on the same filesystem. Never
	// overwrite a prior fight or delete a clip that changed during I/O.
	if (cancelled || !replay.unchanged() || !recording.unchanged() ||
	    !QFile::rename(temp, output))
		return {{}, "Could not safely publish " + output};
	if (clips.removeOriginals && !verifiedBoundary)
		return {output,
			"Could not confirm the keyframe boundary. Kept both originals."};
	if (clips.removeOriginals && !cancelled) {
		for (const File *source : {&replay, &recording})
			if (!source->unchanged() ||
			    !QFile::remove(source->path))
				return {output,
					"Kept original file " + source->path};
	}
	return {output, {}};
}

} // namespace fight
