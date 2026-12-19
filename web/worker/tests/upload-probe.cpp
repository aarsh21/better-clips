/* Run the OBS relay transport against a disposable fixture with a real replay. */
#include "replay.hpp"
#include <QFile>
#include <iostream>

void unpaired(const std::string &) {}

int main(int argc, char **argv)
{
	if (argc != 3)
		return 2;
	Clip clip;
	clip.library.app_url = argv[1];
	std::getline(std::cin, clip.library.upload_token);
	clip.game = "Time trials";
	clip.recorded_at = 1796126400;
	QFile file(argv[2]);
	if (!file.open(QIODevice::ReadOnly))
		return 2;
	const auto bytes = file.readAll();
	LibrarySession session;
	std::string editor, error;
	const std::atomic<bool> stopping{false};
	if (!library_upload(clip, {"Practice lap", "Turn three.", false}, {bytes.begin(), bytes.end()}, session, editor,
			    error, stopping, nullptr))
		return 1;
	std::cout << editor << std::endl;
}
