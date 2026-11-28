// Fixed installation paths and signing policy. Source development derives its
// paths from the current user and authorized launch request.

pub(crate) const RUNTIME_SIGNING_IDENTIFIER: &str = "ai.nimi.runtime";

pub(crate) const RUNTIME_SERVICE_LABEL: &str = "ai.nimi.runtime";

pub(crate) const RUNTIME_SOCKET_PATH: &str = "/private/var/run/nimi/runtime-desktop.sock";

pub(crate) const LOCAL_APP_SOCKET_PATH: &str = "/private/var/run/nimi/runtime-local-app.sock";

pub(crate) const RUNTIME_EXECUTABLE_PATH: &str =
    "/Applications/Nimi.app/Contents/Library/LaunchServices/nimi-runtime";

pub(crate) const LOCAL_APP_HOST_PATH: &str = "/Applications/Nimi.app/Contents/Frameworks/Nimi Local App Host.app/Contents/MacOS/Nimi Local App Host";

pub(crate) const REQUIRE_TRUSTED_ANCHOR: bool = true;

pub(crate) const REQUIRE_NOTARIZATION: bool = true;

pub(crate) const REQUIRE_AD_HOC: bool = false;

pub(crate) const MACOS_TEAM_ID: Option<&str> = option_env!("NIMI_MACOS_TEAM_ID");
