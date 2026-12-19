// SPDX-License-Identifier: GPL-2.0-or-later
#include "gamelogs.hpp"

#include <QDateTime>
#include <QDir>
#include <QFile>
#include <QStandardPaths>
#include <algorithm>
#include <fcntl.h>
#include <sys/inotify.h>
#include <sys/stat.h>
#include <unistd.h>

namespace fight {

QString defaultLogDirectory()
{
	const QString home = QDir::homePath();
	const QString proton =
		"/steamapps/compatdata/8500/pfx/drive_c/users/steamuser/Documents";
	const QString suffix = "/EVE/logs/Gamelogs";
	const QStringList roots = {
		home + "/.local/share/Steam" + proton,
		home + "/.steam/steam" + proton,
		home + "/.var/app/com.valvesoftware.Steam/data/Steam" + proton,
		QStandardPaths::writableLocation(
			QStandardPaths::DocumentsLocation),
		home + "/Documents",
		home + "/.wine/drive_c/users/" + qEnvironmentVariable("USER") +
			"/Documents"};
	for (const auto &root : roots)
		if (QFileInfo(root + suffix).isDir())
			return root + suffix;
	return roots.first() + suffix;
}

static bool recent(qint64 modified)
{
	return modified >= QDateTime::currentSecsSinceEpoch() - 86400;
}

// A marker may span two writes. Only report a match whose last byte is new.
static bool combat(QByteArray &tail, QByteArray bytes)
{
	bytes.replace('\0', ""); // Also accept ASCII markers in UTF-16 logs.
	bytes.prepend(tail);
	bool found = false;
	for (const QByteArrayView marker :
	     {QByteArrayView("combat"),
	      QByteArrayView("has applied bonuses to")}) {
		const qsizetype start =
			std::max<qsizetype>(0, tail.size() + 1 - marker.size());
		if (bytes.indexOf(marker, start) != -1)
			found = true;
	}
	tail = bytes.right(sizeof("has applied bonuses to") - 2);
	return found;
}

GameLogs::~GameLogs()
{
	detach();
}

void GameLogs::detach()
{
	if (events >= 0)
		close(events);
	events = -1;
	attached = false;
	files.clear();
	pending.clear();
}

void GameLogs::setDirectory(const QString &path)
{
	detach();
	directory = QFile::encodeName(path);
	watchingSince = QDateTime::currentSecsSinceEpoch();
	if (!directory.isEmpty())
		scan(true);
}

int GameLogs::recentCount() const
{
	return static_cast<int>(std::count_if(files.cbegin(), files.cend(),
					      [](const Cursor &c) {
						      return recent(c.modified);
					      }));
}

bool GameLogs::scan(bool baseline)
{
	sinceScan.start();
	QDir dir(QFile::decodeName(directory));
	if (!dir.exists() || !dir.isReadable()) {
		detach();
		return false;
	}
	if (!attached) {
		events = inotify_init1(IN_NONBLOCK | IN_CLOEXEC);
		constexpr auto mask = IN_CREATE | IN_MODIFY | IN_CLOSE_WRITE |
				      IN_MOVED_TO | IN_MOVED_FROM | IN_DELETE |
				      IN_DELETE_SELF | IN_MOVE_SELF |
				      IN_ONLYDIR;
		if (events >= 0 &&
		    inotify_add_watch(events, directory.constData(), mask) <
			    0) {
			close(events);
			events = -1;
		}
		attached = true;
	}

	// Remember the EOF of old files too. A dormant EVE client can resume
	// writing without creating another file or replaying its history.
	bool found = false;
	QSet<QByteArray> present;
	for (const QString &file : dir.entryList(
		     {"*.txt"}, QDir::Files | QDir::NoSymLinks, QDir::NoSort)) {
		const auto name = QFile::encodeName(file);
		present.insert(name);
		found |= update(name, baseline);
	}
	files.removeIf([&](const auto &item) {
		return !present.contains(item.key());
	});
	return found;
}

bool GameLogs::update(const QByteArray &name, bool baseline)
{
	const auto path = directory + '/' + name;
	struct stat st = {};
	if (lstat(path.constData(), &st) || !S_ISREG(st.st_mode)) {
		files.remove(name);
		return false;
	}
	// When the folder appears after startup, consume writes made
	// while waiting but ignore history from a restored directory.
	if (!files.contains(name) && st.st_mtime < watchingSince)
		baseline = true;
	auto &cursor = files[name];
	if (cursor.inode != st.st_ino || cursor.device != st.st_dev ||
	    st.st_size < cursor.position)
		cursor = {st.st_dev, st.st_ino, 0, 0, {}, {}};
	cursor.modified = st.st_mtime;
	if (!recent(st.st_mtime)) {
		cursor.position = st.st_size;
		cursor.tail.clear();
		cursor.anchor.clear();
		return false;
	}

	if (!baseline && st.st_size == cursor.position &&
	    cursor.anchor.isEmpty())
		return false;
	QFile input;
	const int fd = open(path.constData(),
			    O_RDONLY | O_CLOEXEC | O_NONBLOCK | O_NOFOLLOW);
	if (fd < 0 || !input.open(fd, QIODevice::ReadOnly,
				  QFileDevice::AutoCloseHandle)) {
		if (fd >= 0)
			close(fd);
		if (baseline)
			cursor.position = st.st_size;
		return false;
	}
	if (fstat(fd, &st) || !S_ISREG(st.st_mode) ||
	    st.st_ino != cursor.inode || st.st_dev != cursor.device)
		return false;

	// A truncate and rewrite can already exceed the old length by the
	// time inotify is drained. Check a small overlap before seeking.
	if (baseline) {
		cursor.position = st.st_size;
	} else if (!cursor.anchor.isEmpty() &&
		   (!input.seek(cursor.position - cursor.anchor.size()) ||
		    input.read(cursor.anchor.size()) != cursor.anchor)) {
		cursor.position = 0;
		cursor.tail.clear();
	}
	if (!input.seek(cursor.position))
		return false;

	bool found = false;
	// Bound work on each frontend tick when a large file is imported.
	const auto end =
		std::min<qint64>(st.st_size, cursor.position + 512 * 1024);
	while (cursor.position < end) {
		const auto bytes = input.read(
			std::min<qint64>(65536, end - cursor.position));
		if (bytes.isEmpty())
			break;
		found |= combat(cursor.tail, bytes);
		cursor.position += bytes.size();
	}
	if (cursor.position < st.st_size)
		pending.insert(name);
	if (input.seek(std::max<qint64>(0, cursor.position - 32)))
		cursor.anchor =
			input.read(std::min<qint64>(32, cursor.position));
	return found;
}

bool GameLogs::poll()
{
	if (directory.isEmpty())
		return false;
	if (!attached)
		return scan(false);

	// Periodic reconciliation covers dropped events and non-inotify
	// filesystems without keeping a descriptor open per EVE session.
	bool rescan = sinceScan.elapsed() >= (events < 0 ? 1000 : 30000);
	QSet<QByteArray> changed;
	changed.swap(pending);
	QHash<quint32, Cursor> moved;
	alignas(inotify_event) char buf[16384];
	while (events >= 0) {
		const auto size = read(events, buf, sizeof(buf));
		if (size <= 0)
			break;
		for (ssize_t i = 0; i < size;) {
			const auto *event =
				reinterpret_cast<const inotify_event *>(buf +
									i);
			i += sizeof(*event) + event->len;
			if (event->mask &
			    (IN_MOVE_SELF | IN_DELETE_SELF | IN_IGNORED)) {
				watchingSince =
					QDateTime::currentSecsSinceEpoch();
				detach();
				return scan(false);
			}
			if (event->mask & IN_Q_OVERFLOW)
				rescan = true;
			if (!event->len || (event->mask & IN_ISDIR))
				continue;
			QByteArray name(event->name);
			if (!name.toLower().endsWith(".txt"))
				continue;
			if ((event->mask & IN_MOVED_FROM) &&
			    files.contains(name))
				moved.insert(event->cookie, files.take(name));
			if ((event->mask & IN_MOVED_TO) &&
			    moved.contains(event->cookie))
				files.insert(name, moved.take(event->cookie));
			changed.insert(name);
		}
	}
	if (rescan)
		return scan(false);
	bool found = false;
	for (const auto &name : changed)
		found |= update(name, false);
	return found;
}

} // namespace fight
