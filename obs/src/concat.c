// SPDX-License-Identifier: GPL-2.0-or-later
// Adapted from JesseSwale/obs-fightrecorder 0.5.0, src/plugin-main.c
// Copyright (C) 2024-2025, Jesse Swale

#ifndef _WIN32
#define _GNU_SOURCE
#endif
#include "concat.h"

#include <libavformat/avformat.h>
#include <libavutil/avstring.h>
#include <libavutil/sha.h>
#include <libavutil/time.h>
#include <errno.h>
#include <inttypes.h>
#include <stdio.h>
#include <string.h>

#ifdef _WIN32
#include <windows.h>
#include <wchar.h>
#else
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

#define MAX_STREAMS 8

struct identity {
	uint64_t volume, id, size, modified;
};

#ifdef _WIN32
static wchar_t *wide(const char *path)
{
	int n = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path, -1,
				    NULL, 0);
	if (!n)
		return NULL;
	wchar_t *result = av_malloc_array(n, sizeof(wchar_t));
	if (result && !MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path,
					   -1, result, n))
		av_freep(&result);
	return result;
}

static bool inspect(const char *path, struct identity *info)
{
	wchar_t *name = wide(path);
	if (!name)
		return false;
	HANDLE file = CreateFileW(
		name, FILE_READ_ATTRIBUTES,
		FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL,
		OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT, NULL);
	av_free(name);
	if (file == INVALID_HANDLE_VALUE)
		return false;
	BY_HANDLE_FILE_INFORMATION st;
	BOOL ok = GetFileInformationByHandle(file, &st);
	CloseHandle(file);
	if (!ok || (st.dwFileAttributes &
		    (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)))
		return false;
	info->volume = st.dwVolumeSerialNumber;
	info->id = ((uint64_t)st.nFileIndexHigh << 32) | st.nFileIndexLow;
	info->size = ((uint64_t)st.nFileSizeHigh << 32) | st.nFileSizeLow;
	info->modified = ((uint64_t)st.ftLastWriteTime.dwHighDateTime << 32) |
			 st.ftLastWriteTime.dwLowDateTime;
	return info->size > 0;
}

static bool reserve(const char *path)
{
	wchar_t *name = wide(path);
	if (!name)
		return false;
	HANDLE file = CreateFileW(name, GENERIC_WRITE, 0, NULL, CREATE_NEW,
				  FILE_ATTRIBUTE_NORMAL, NULL);
	av_free(name);
	if (file == INVALID_HANDLE_VALUE)
		return false;
	CloseHandle(file);
	return true;
}

static bool publish(const char *temp, const char *path)
{
	wchar_t *a = wide(temp), *b = wide(path);
	bool ok = a && b && MoveFileW(a, b);
	av_free(a);
	av_free(b);
	return ok;
}

static bool remove_file(const char *path)
{
	wchar_t *name = wide(path);
	bool ok = name && DeleteFileW(name);
	av_free(name);
	return ok;
}
#else
static bool inspect(const char *path, struct identity *info)
{
	struct stat st;
	if (lstat(path, &st) || !S_ISREG(st.st_mode) || st.st_size <= 0)
		return false;
	info->volume = st.st_dev;
	info->id = st.st_ino;
	info->size = st.st_size;
	info->modified =
		(uint64_t)st.st_mtim.tv_sec * 1000000000 + st.st_mtim.tv_nsec;
	return true;
}

static bool reserve(const char *path)
{
	FILE *file = fopen(path, "wbx");
	if (!file)
		return false;
	fclose(file);
	return true;
}

static bool publish(const char *temp, const char *path)
{
	return renameat2(AT_FDCWD, temp, AT_FDCWD, path, RENAME_NOREPLACE) == 0;
}

static bool remove_file(const char *path)
{
	return unlink(path) == 0;
}
#endif

static bool unchanged(const char *path, const struct identity *before)
{
	struct identity now;
	return inspect(path, &now) && before->volume == now.volume &&
	       before->id == now.id && before->size == now.size &&
	       before->modified == now.modified;
}

static int open_media(AVFormatContext **input, const char *path)
{
	AVDictionary *options = NULL;
	av_dict_set(&options, "protocol_whitelist", "file", 0);
	int rc = avformat_open_input(input, path, NULL, &options);
	av_dict_free(&options);
	return rc < 0 ? rc : avformat_find_stream_info(*input, NULL);
}

static bool compatible(const AVCodecParameters *a, const AVCodecParameters *b)
{
	// The merged stream has only the replay's CodecPrivate header. Even
	// H.264 streams of the same profile and size can use different PPSs.
	return a->codec_type == b->codec_type && a->codec_id == b->codec_id &&
	       a->width == b->width && a->height == b->height &&
	       a->sample_rate == b->sample_rate &&
	       (a->codec_type != AVMEDIA_TYPE_AUDIO ||
		av_channel_layout_compare(&a->ch_layout, &b->ch_layout) == 0) &&
	       a->extradata_size == b->extradata_size &&
	       (!a->extradata_size ||
		!memcmp(a->extradata, b->extradata, a->extradata_size));
}

// Hash each track independently. Muxers may reorder tracks, but the byte
// boundaries, payload and order within a track must survive a stream copy.
struct track_check {
	struct AVSHA *sha;
	uint8_t expected[32];
	uint64_t packets;
};

static void hash_bytes(struct AVSHA *sha, const uint8_t *data, int size)
{
	av_sha_update(sha, (const uint8_t *)&size, sizeof(size));
	if (size)
		av_sha_update(sha, data, (size_t)size);
}

static bool init_check(struct track_check *check, const AVCodecParameters *par)
{
	if (!check->sha)
		check->sha = av_sha_alloc();
	if (!check->sha || av_sha_init(check->sha, 256) < 0)
		return false;
	hash_bytes(check->sha, par->extradata, par->extradata_size);
	return true;
}

// Preserve the original two-pass packet order and independent max + 1
// PTS/DTS offsets. The recording includes every packet, even with a shared encoder.
static int concatenate(const char *const input[2], const char *temp,
		       const char *output, struct track_check *checks,
		       unsigned *streams)
{
	AVFormatContext *out_ctx = NULL, *in_ctx = NULL;
	int64_t pts_offset[MAX_STREAMS] = {0}, dts_offset[MAX_STREAMS] = {0};
	int64_t max_pts[MAX_STREAMS] = {0}, max_dts[MAX_STREAMS] = {0};
	int rc = avformat_alloc_output_context2(&out_ctx, NULL, NULL, output);
	if (rc < 0)
		return rc;

	for (int i = 0; i < 2; i++) {
		rc = open_media(&in_ctx, input[i]);
		if (rc < 0)
			goto done;
		if (!in_ctx->nb_streams || in_ctx->nb_streams > MAX_STREAMS ||
		    (i && in_ctx->nb_streams != out_ctx->nb_streams) ||
		    av_find_best_stream(in_ctx, AVMEDIA_TYPE_VIDEO, -1, -1,
					NULL, 0) < 0) {
			rc = AVERROR_INVALIDDATA;
			goto done;
		}
		for (unsigned j = 0; j < in_ctx->nb_streams; j++) {
			AVStream *in_stream = in_ctx->streams[j];
			if (i == 0) {
				AVStream *out_stream =
					avformat_new_stream(out_ctx, NULL);
				if (!out_stream) {
					rc = AVERROR(ENOMEM);
					goto done;
				}
				rc = avcodec_parameters_copy(
					out_stream->codecpar,
					in_stream->codecpar);
				if (rc < 0)
					goto done;
				out_stream->time_base = in_stream->time_base;
				if (checks &&
				    !init_check(&checks[j],
						in_stream->codecpar)) {
					rc = AVERROR(ENOMEM);
					goto done;
				}
			} else if (!compatible(in_stream->codecpar,
					       out_ctx->streams[j]->codecpar)) {
				rc = AVERROR_INVALIDDATA;
				goto done;
			}
		}
		if (i == 0) {
			*streams = out_ctx->nb_streams;
			rc = avio_open(&out_ctx->pb, temp, AVIO_FLAG_WRITE);
			if (rc < 0)
				goto done;
			rc = avformat_write_header(out_ctx, NULL);
			if (rc < 0)
				goto done;
		}

		AVPacket pkt;
		uint64_t packets[MAX_STREAMS] = {0};
		while ((rc = av_read_frame(in_ctx, &pkt)) >= 0) {
			unsigned j = (unsigned)pkt.stream_index;
			if (j >= *streams ||
			    (pkt.flags & AV_PKT_FLAG_CORRUPT)) {
				av_packet_unref(&pkt);
				rc = AVERROR_INVALIDDATA;
				goto done;
			}
			AVStream *in_stream = in_ctx->streams[j];
			AVStream *out_stream = out_ctx->streams[j];
			av_packet_rescale_ts(&pkt, in_stream->time_base,
					     out_stream->time_base);
			if (pkt.pts >= INT64_MAX - pts_offset[j] ||
			    pkt.dts >= INT64_MAX - dts_offset[j]) {
				av_packet_unref(&pkt);
				rc = AVERROR_INVALIDDATA;
				goto done;
			}
			if (pkt.pts != AV_NOPTS_VALUE) {
				max_pts[j] = FFMAX(max_pts[j], pkt.pts);
				pkt.pts += pts_offset[j];
			}
			if (pkt.dts != AV_NOPTS_VALUE) {
				max_dts[j] = FFMAX(max_dts[j], pkt.dts);
				pkt.dts += dts_offset[j];
			} else if (out_ctx->oformat->flags &
				   AVFMT_TS_NONSTRICT) {
				// OBS Matroska omits DTS on the first B-frame reorder window.
				// Never add the offset to AV_NOPTS_VALUE. The muxer permits
				// equal DTS until the first real timestamp (normally zero).
				pkt.dts = dts_offset[j];
			}
			pkt.pos = -1;
			if (checks)
				hash_bytes(checks[j].sha, pkt.data, pkt.size);
			rc = av_interleaved_write_frame(out_ctx, &pkt);
			av_packet_unref(&pkt);
			if (rc < 0)
				goto done;
			packets[j]++;
		}
		if (rc != AVERROR_EOF)
			goto done;
		if (in_ctx->pb && in_ctx->pb->error < 0) {
			rc = in_ctx->pb->error;
			goto done;
		}
		for (unsigned j = 0; j < *streams; j++) {
			if (!packets[j]) {
				rc = AVERROR_INVALIDDATA;
				goto done;
			}
			if (checks)
				checks[j].packets += packets[j];
			pts_offset[j] = max_pts[j] + 1;
			dts_offset[j] = max_dts[j] + 1;
		}
		avformat_close_input(&in_ctx);
	}
	rc = av_write_trailer(out_ctx);
done:
	avformat_close_input(&in_ctx);
	if (out_ctx->pb) {
		int closed = avio_closep(&out_ctx->pb);
		if (rc >= 0)
			rc = closed;
	}
	avformat_free_context(out_ctx);
	return rc;
}

// Check the final muxed file before allowing the opt-in deletion of originals.
static bool verified(const char *temp, struct track_check *checks,
		     unsigned streams)
{
	AVFormatContext *ctx = NULL;
	uint64_t actual[MAX_STREAMS] = {0};
	AVPacket packet;
	int rc = open_media(&ctx, temp);
	if (rc < 0 || ctx->nb_streams != streams) {
		avformat_close_input(&ctx);
		return false;
	}
	for (unsigned i = 0; i < streams; i++) {
		av_sha_final(checks[i].sha, checks[i].expected);
		if (!init_check(&checks[i], ctx->streams[i]->codecpar)) {
			avformat_close_input(&ctx);
			return false;
		}
	}
	while ((rc = av_read_frame(ctx, &packet)) >= 0) {
		if ((unsigned)packet.stream_index >= streams ||
		    (packet.flags & AV_PKT_FLAG_CORRUPT)) {
			av_packet_unref(&packet);
			rc = AVERROR_INVALIDDATA;
			break;
		}
		actual[packet.stream_index]++;
		hash_bytes(checks[packet.stream_index].sha, packet.data,
			   packet.size);
		av_packet_unref(&packet);
	}
	if (ctx->pb && ctx->pb->error < 0)
		rc = ctx->pb->error;
	avformat_close_input(&ctx);
	if (rc != AVERROR_EOF)
		return false;
	for (unsigned i = 0; i < streams; i++) {
		uint8_t digest[32];
		av_sha_final(checks[i].sha, digest);
		if (actual[i] != checks[i].packets ||
		    memcmp(digest, checks[i].expected, sizeof(digest)))
			return false;
	}
	return true;
}

int concat_recording_tuple(const char *replay, const char *recording,
			   const char *directory, bool cleanup, char **output)
{
	*output = NULL;
	const char *inputs[] = {replay, recording};
	struct identity before[2];
	if (!replay || !recording || !inspect(replay, &before[0]) ||
	    !inspect(recording, &before[1]) ||
	    (before[0].volume == before[1].volume &&
	     before[0].id == before[1].id))
		return AVERROR(EINVAL);

	const char *slash = strrchr(recording, '/');
#ifdef _WIN32
	const char *backslash = strrchr(recording, '\\');
	if (backslash && (!slash || backslash > slash))
		slash = backslash;
#endif
	if (!slash || !slash[1])
		return AVERROR(EINVAL);
	const bool same_directory = !directory || !*directory;
	if (same_directory)
		directory = recording;
	size_t len = same_directory ? (size_t)(slash - recording)
				    : strlen(directory);
	while (len && (directory[len - 1] == '/' || directory[len - 1] == '\\'))
		len--;
	char *path =
		av_asprintf("%.*s/Fight %s", (int)len, directory, slash + 1);
	char *temp = av_asprintf("%.*s/.fightrecorder-%" PRId64 ".tmp",
				 (int)len, directory, av_gettime_relative());
	if (!path || !temp || !reserve(temp)) {
		av_free(path);
		av_free(temp);
		return AVERROR(EIO);
	}

	struct track_check checks[MAX_STREAMS] = {0};
	unsigned streams = 0;
	int rc = concatenate(inputs, temp, path, cleanup ? checks : NULL,
			     &streams);
	if (rc == 0 && cleanup && !verified(temp, checks, streams))
		rc = AVERROR_INVALIDDATA;
	for (unsigned i = 0; i < MAX_STREAMS; i++)
		av_free(checks[i].sha);
	if (rc == 0 &&
	    (!unchanged(replay, &before[0]) ||
	     !unchanged(recording, &before[1]) || !publish(temp, path)))
		rc = AVERROR(EIO);
	if (rc < 0) {
		remove_file(temp);
		av_free(path);
	} else {
		*output = path;
		if (cleanup) {
			for (int i = 0; i < 2; i++) {
				if (!unchanged(inputs[i], &before[i]) ||
				    !remove_file(inputs[i])) {
					rc = 1;
					break;
				}
			}
		}
	}
	av_free(temp);
	return rc;
}
