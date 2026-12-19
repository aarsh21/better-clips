#include "replay.hpp"
#include "library-http.hpp"

#include <QCryptographicHash>
#include <QDesktopServices>
#include <QJsonDocument>
#include <QPointer>
#include <QTcpServer>
#include <QTcpSocket>
#include <QTimer>
#include <QUrlQuery>
#include <QUuid>
#include <memory>

namespace {
using namespace library_http;
std::unique_ptr<QObject> pairing;
QPointer<QTcpServer> sign_in_listener;

QObject *pairing_owner()
{
	if (!pairing)
		pairing = std::make_unique<QObject>();
	return pairing.get();
}

void sign_in_failed(const std::function<void(bool, const std::string &)> &done, const char *message)
{
	blog(LOG_WARNING, "[better-clips] %s", message);
	done(false, message);
}

bool clear_pairing(const std::string &token)
{
	auto current = get_library_settings();
	if (token.empty() || current.upload_token != token)
		return false;
	current.upload_token.clear();
	current.email.clear();
	current.account_id.clear();
	set_library_settings(current);
	return true;
}
} // namespace

void cancel_library_sign_in()
{
	delete sign_in_listener.data(); // also cancels pending exchanges owned by the listener
}

void library_connect_async(const std::string &app_url, std::function<void(bool, const std::string &)> done)
{
	cancel_library_sign_in();
	QUrl base(QString::fromStdString(app_url), QUrl::StrictMode);
	if (!base.isValid() || base.host().isEmpty() || !base.userInfo().isEmpty() ||
	    (base.scheme() != "https" &&
	     !(base.scheme() == "http" && (base.host() == "127.0.0.1" || base.host() == "localhost")))) {
		sign_in_failed(done, "The Better Clips app address must use HTTPS.");
		return;
	}
	// Use the same origin serialization as the app's session and editor URLs.
	base = base.adjusted(QUrl::RemovePath | QUrl::RemoveQuery | QUrl::RemoveFragment);
	if (base.port() == (base.scheme() == "https" ? 443 : 80))
		base.setPort(-1);
	auto *server = new QTcpServer(pairing_owner());
	sign_in_listener = server;
	if (!server->listen(QHostAddress::LocalHost, 0)) {
		server->deleteLater();
		sign_in_failed(done, "Could not listen for sign-in on this computer.");
		return;
	}
	const QString state = QUuid::createUuid().toString(QUuid::WithoutBraces);
	const QString verifier =
		QUuid::createUuid().toString(QUuid::Id128) + QUuid::createUuid().toString(QUuid::Id128);
	const QString challenge =
		QString::fromLatin1(QCryptographicHash::hash(verifier.toLatin1(), QCryptographicHash::Sha256)
					    .toBase64(QByteArray::Base64UrlEncoding | QByteArray::OmitTrailingEquals));
	auto *timeout = new QTimer(server);
	timeout->setSingleShot(true);
	QObject::connect(timeout, &QTimer::timeout, server, [server, done] {
		server->close();
		server->deleteLater();
		sign_in_failed(done, "Sign-in timed out. Try again.");
	});
	timeout->start(600000);
	QObject::connect(server, &QTcpServer::newConnection, server, [=] {
		auto *s = server->nextPendingConnection();
		s->setReadBufferSize(8192);
		QObject::connect(s, &QTcpSocket::disconnected, s, &QObject::deleteLater);
		QObject::connect(s, &QTcpSocket::readyRead, s, [=] {
			if (!s->canReadLine()) {
				if (s->bytesAvailable() >= 8192)
					s->abort();
				return;
			}
			auto line = s->readLine().split(' ');
			QUrl url = QUrl::fromEncoded(line.value(1));
			QUrlQuery query(url);
			auto code = query.queryItemValue("code");
			if (!server->isListening() || line.value(0) != "GET" || url.path() != "/callback" ||
			    (code.isEmpty() && !query.hasQueryItem("error")) ||
			    query.queryItemValue("state") != state) {
				s->write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\nInvalid sign-in.");
				s->disconnectFromHost();
				return;
			}
			server->close();
			timeout->stop();
			s->write(
				"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\nReturn to OBS to finish connecting Better Clips.");
			s->flush();
			s->disconnectFromHost();
			if (query.hasQueryItem("error")) {
				server->deleteLater();
				auto encoded = query.queryItemValue("error_description", QUrl::FullyEncoded).toUtf8();
				auto reason =
					QUrl::fromPercentEncoding(encoded.replace('+', ' ')).simplified().left(500);
				done(false, reason.isEmpty() ? query.queryItemValue("error").left(100).toStdString()
							     : reason.toStdString());
				return;
			}
			send(server,
			     {base.resolved(QUrl("/api/library/obs/exchange")),
			      "POST",
			      {"Content-Type: application/json"},
			      QJsonDocument(QJsonObject{{"code", code}, {"verifier", verifier}}).toJson()},
			     [=](const Reply &r) {
				     auto settings = get_library_settings();
				     settings.app_url = base.toEncoded().toStdString();
				     settings.upload_token = r.json.value("uploadToken").toString().toStdString();
				     settings.account_id = r.json.value("accountId").toString().toStdString();
				     settings.email = r.json.value("email").toString().toStdString();
				     const bool ok = r.ok() && settings.connected() && !settings.email.empty();
				     if (ok)
					     set_library_settings(settings);
				     else
					     blog(LOG_WARNING, "[better-clips] Pairing exchange failed (%s)",
						  r.diagnostic().c_str());
				     server->deleteLater();
				     done(ok, ok ? "" : "Could not finish sign-in. Try again.");
			     });
		});
	});
	auto url = base.resolved(QUrl("/api/library/connect"));
	url.setQuery(QUrlQuery({{"purpose", "pair"},
				{"obs_port", QString::number(server->serverPort())},
				{"obs_state", state},
				{"obs_challenge", challenge}}));
	if (!QDesktopServices::openUrl(url)) {
		timeout->stop();
		server->close();
		server->deleteLater();
		sign_in_failed(done, "Could not open the browser.");
	}
}

void unpaired(const std::string &token)
{
	if (clear_pairing(token))
		notify_user(reconnect_notice);
}

void check_library_pairing()
{
	const auto account = get_library_settings();
	if (!account.connected())
		return;
	const auto url = QUrl(QString::fromStdString(account.app_url)).resolved(QUrl("/api/library/obs/status"));
	send(pairing_owner(),
	     {url, "GET", {"Authorization: Bearer " + QByteArray::fromStdString(account.upload_token)}},
	     [token = account.upload_token](const Reply &r) {
		     if (r.code != CURLE_OK)
			     return;
		     if (r.status == 401) {
			     unpaired(token);
			     return;
		     }
		     const auto id = r.json.value("accountId").toString().toStdString();
		     const auto email = r.json.value("email").toString().toStdString();
		     auto current = get_library_settings();
		     if (r.status != 200 || current.upload_token != token || id.empty() || email.empty())
			     return;
		     if (current.account_id != id)
			     unpaired(token);
		     else if (current.email != email) {
			     current.email = email;
			     set_library_settings(current);
		     }
	     });
}

void library_disconnect(std::function<void(bool)> done)
{
	const auto account = get_library_settings();
	const auto url = QUrl(QString::fromStdString(account.app_url)).resolved(QUrl("/api/library/obs/unpair"));
	send(pairing_owner(),
	     {url,
	      "POST",
	      {"Content-Type: application/json",
	       "Authorization: Bearer " + QByteArray::fromStdString(account.upload_token)},
	      "{}"},
	     [token = account.upload_token, done = std::move(done)](const Reply &r) {
		     const bool ok = r.ok() || (r.code == CURLE_OK && r.status == 401);
		     if (ok)
			     clear_pairing(token);
		     else {
			     blog(LOG_WARNING, "[better-clips] Unpair failed (%s)", r.diagnostic().c_str());
			     notify_user("Better Clips: could not unpair this OBS. Try again.");
		     }
		     done(ok);
	     });
}

void stop_library_pairing()
{
	pairing.reset();
}
