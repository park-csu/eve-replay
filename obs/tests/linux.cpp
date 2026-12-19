// SPDX-License-Identifier: GPL-2.0-or-later
#include "gamelogs.hpp"

#include <QCoreApplication>
#include <QDateTime>
#include <QDir>
#include <QFile>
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

int main(int argc, char **argv)
{
	QCoreApplication app(argc, argv);
	try {
		testLogs();
		std::cout << "Game logs passed\n";
		return 0;
	} catch (const std::exception &failure) {
		std::cerr << failure.what() << '\n';
		return 1;
	}
}
