#include "replay.hpp"
#include "library-http.hpp"

#include <QDateTime>
#include <QJsonDocument>
#include <QObject>
#include <QRegularExpression>
#include <algorithm>

namespace {
QString text(const std::string &s)
{
	return QString::fromStdString(s);
}
} // namespace

std::string library_title(const std::string &title_template, const std::string &game, time_t when)
{
	const auto date = QDateTime::fromSecsSinceEpoch(when);
	QString s = text(title_template)
			    .replace("{date}", date.toString("yyyy-MM-dd"))
			    .replace("{time}", date.toString("HH:mm"))
			    .replace("{game}", game.empty() ? QStringLiteral("Replay") : text(game))
			    .trimmed();
	return s.isEmpty() ? "Replay" : QString::fromStdU32String(s.toStdU32String().substr(0, 100)).toStdString();
}

bool library_upload(const Clip &clip, const LibraryUpload &details, const std::vector<uint8_t> &mp4,
		    LibrarySession &session, std::string &editor, std::string &error, const std::atomic<bool> &stopping,
		    QObject *owner)
{
	using namespace library_http;
	const QUrl base(text(clip.library.app_url));
	const auto auth = "Authorization: Bearer " + QByteArray::fromStdString(clip.library.upload_token);
	const qint64 total = static_cast<qint64>(mp4.size());
	qint64 offset = 0;
	error.clear();
	editor.clear();
	session.permanent_failure = false;
	auto transfer = [&](Request req) {
		req.headers.append(auth);
		if (session.progress && !req.body.isEmpty() && qstrcmp(req.method, "PUT") == 0)
			req.progress = [&](qint64 sent) {
				session.progress(offset + sent);
			};
		auto r = perform(req, stopping);
		if (r.code != CURLE_OK)
			r.status = 0; // Incomplete response, even if its headers arrived.
		if (r.status == 401 && owner)
			QMetaObject::invokeMethod(
				owner, [token = clip.library.upload_token] { unpaired(token); }, Qt::QueuedConnection);
		return r;
	};
	auto post = [&](const char *path, QJsonObject data) {
		return transfer({base.resolved(QUrl(path)),
				 "POST",
				 {"Content-Type: application/json"},
				 QJsonDocument(data).toJson(QJsonDocument::Compact),
				 60});
	};
	auto fail = [&](const std::string &message, bool permanent = false) {
		session.permanent_failure = permanent;
		error = message;
		return false;
	};
	auto failed_request = [&](const Reply &r) {
		// Server messages are useful in the UI, but may contain credentials. Never log them.
		blog(LOG_WARNING, "[better-clips] YouTube upload failed (%s)", r.diagnostic().c_str());
		auto message = r.json.value("error").toString();
		return fail(message.isEmpty() ? "YouTube upload failed (" + r.diagnostic() + ")"
					      : message.toStdString(),
			    permanent_http_error(r.status));
	};
	auto checkpoint = [&] {
		if (!session.checkpoint || session.checkpoint())
			return true;
		return fail("Cannot save upload progress. Check disk space and permissions.", true);
	};
	bool query = !session.url.empty();
	if (!query && !session.uploaded) {
		auto r = post("/api/library/obs/upload/start",
			      {{"title", text(details.title)},
			       {"description", text(details.description)},
			       {"madeForKids", details.made_for_kids},
			       {"size", total},
			       {"category", text(clip.game)},
			       {"recordedAt",
				QDateTime::fromSecsSinceEpoch(clip.recorded_at).toUTC().toString(Qt::ISODate)}});
		if (!r.ok())
			return failed_request(r);
		session.url = r.json.value("sessionUrl").toString().toStdString();
		session.clip_id = r.json.value("clipId").toString().toStdString();
	}
	// Build every authorized PUT from the paired origin, never from a server
	// or keyring URL. Require the exact endpoint for this clip, even on resume.
	const QString id = text(session.clip_id);
	static const QRegularExpression valid_id(QStringLiteral("\\A[A-Za-z0-9_-]+\\z"));
	if (!valid_id.match(id).hasMatch())
		return fail("Invalid library clip ID.", true);
	const QUrl upload = base.resolved(QUrl("/api/library/obs/upload/" + id));
	if (!session.uploaded && session.url != upload.toEncoded().toStdString())
		return fail("Unexpected Better Clips upload address.", true);
	if (!checkpoint())
		return false;
	const auto expected = base.resolved(QUrl("/apps/?edit=" + id)).toEncoded().toStdString();
	if (session.uploaded) {
		// A lost completion reply may already have finalized the clip.
		auto r = transfer({base.resolved(QUrl("/api/library/obs/upload/status?clipId=" + id))});
		if (r.ok() && r.json.value("status") == "ready" &&
		    r.json.value("url").toString().toStdString() == expected) {
			editor = expected;
			return true;
		}
		if (r.status == 401 || stopping)
			return failed_request(r);
	}
	while (!session.uploaded) {
		const qint64 n = query ? 0 : std::min<qint64>(8 * 1024 * 1024, total - offset);
		const QByteArray range =
			(query ? QByteArray("bytes *")
			       : "bytes " + QByteArray::number(offset) + "-" + QByteArray::number(offset + n - 1)) +
			"/" + QByteArray::number(total);
		auto bytes = QByteArray::fromRawData(reinterpret_cast<const char *>(mp4.data() + offset), n);
		auto r = transfer({upload, "PUT", {"Content-Type: video/mp4", "Content-Range: " + range}, bytes, 60});
		if (r.status == 404 || r.status == 410)
			return fail("Upload session expired. Check YouTube Studio before uploading again.", true);
		if (r.status == 308) {
			bool ok = false;
			qint64 last = r.range.mid(8).toLongLong(&ok);
			if (!r.range.isEmpty() &&
			    (!r.range.startsWith("bytes=0-") || !ok || last < 0 || last >= total - 1))
				return fail("Better Clips reported an unexpected upload position.");
			qint64 next = r.range.isEmpty() ? 0 : last + 1;
			if (!query && (next <= offset || next > offset + n))
				return fail("Better Clips has not confirmed this part yet.");
			offset = next;
			if (session.progress)
				session.progress(offset);
			query = false;
			continue;
		}
		if (!r.ok())
			return failed_request(r);
		if (r.json.value("id").toString() != id)
			return fail("Better Clips did not confirm this clip.");
		session.uploaded = true;
		if (!checkpoint())
			return false;
	}
	auto r = post("/api/library/obs/upload/complete", {{"clipId", id}});
	if (!r.ok())
		return failed_request(r);
	if (r.json.value("url").toString().toStdString() != expected)
		return fail("Better Clips did not confirm the editor address.");
	editor = expected;
	return true;
}
