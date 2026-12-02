#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
export MACOSX_DEPLOYMENT_TARGET=14.0
work=$(mktemp -d "${TMPDIR:-/tmp}/keykeep-build.XXXXXXXX")
registry=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
app="$work/KeyKeep.app"
cleanup() {
    if [[ -d "$app" ]]; then "$registry" -u "$app" >/dev/null 2>&1 || true; fi
    /bin/rm -R "$work"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
flags=()
bundle_id=com.max.keykeep.desktop
probe=
if [[ "${1:-}" == "--ui-test" ]]; then
    app="$work/KeyKeepTest.app"
    probe=smoke.js
elif [[ "${1:-}" == "--touch-id-test" ]]; then
    app="$work/KeyKeepTouchIDTest.app"
    probe=touch-id.js
fi
if [[ -n "$probe" ]]; then
    cargo build --locked --release -p keykeep-core --features native-ui-test
    bundle_id="com.max.keykeep.tests.${probe%.js}"
    flags=(-D UI_TEST)
else
    cargo build --locked --release -p keykeep-core
fi
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources/ui"
cp native/macos/KeyKeep.icns "$app/Contents/Resources/"
cp native/ui/* "$app/Contents/Resources/ui/"
cp -R native/macos/site "$app/Contents/Resources/Site"
version=0.1.0
sed -e "s/@KEYKEEP_VERSION@/$version/g" -e "s/@KEYKEEP_DATE@/$(date -u +%Y-%m-%d)/g" native/ui/index.html > "$app/Contents/Resources/ui/index.html"
if [[ -n "$probe" ]]; then cp "native/macos/tests/$probe" "$app/Contents/Resources/smoke.js"; fi
cp -R native/macos/terminal "$app/Contents/Resources/Terminal"
xcrun clang -Os -c native/macos/RemotePTY.c -o "$work/RemotePTY.o"
xcrun swiftc "${flags[@]+"${flags[@]}"}" -O -import-objc-header native/include/KeyKeep.h native/macos/main.swift native/macos/VaultWorker.swift native/macos/SFTPChannel.swift native/macos/RemoteTerminal.swift "$work/RemotePTY.o" native/macos/Autofill.swift native/macos/CodexConnection.swift native/macos/BrowserProfiles.swift native/macos/Fingerprint.swift native/macos/VaultCatalog.swift native/macos/VaultTrash.swift native/macos/DiskAccount.swift target/release/libkeykeep_core.a -o "$app/Contents/MacOS/KeyKeep"
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>$bundle_id</string>
<key>CFBundleName</key><string>KeyKeep</string>
<key>CFBundleURLTypes</key><array><dict><key>CFBundleURLName</key><string>KeyKeep OAuth</string><key>CFBundleURLSchemes</key><array><string>keykeep</string></array></dict></array>
<key>CFBundleDocumentTypes</key><array>
<dict><key>CFBundleTypeName</key><string>KeyKeep Vault</string><key>CFBundleTypeRole</key><string>Editor</string><key>LSHandlerRank</key><string>Owner</string><key>CFBundleTypeExtensions</key><array><string>kk</string></array></dict>
<dict><key>CFBundleTypeName</key><string>KeePass Database</string><key>CFBundleTypeRole</key><string>Viewer</string><key>LSHandlerRank</key><string>Alternate</string><key>CFBundleTypeExtensions</key><array><string>kdbx</string></array></dict>
</array>
<key>CFBundleIconFile</key><string>KeyKeep.icns</string>
<key>CFBundleExecutable</key><string>KeyKeep</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>$version</string>
</dict></plist>
PLIST
if [[ -n "$probe" ]]; then /usr/libexec/PlistBuddy -c "Delete :CFBundleDocumentTypes" "$app/Contents/Info.plist"; /usr/libexec/PlistBuddy -c "Delete :CFBundleURLTypes" "$app/Contents/Info.plist"; fi
signer=-
if [[ -z "$probe" && ( -n "${KEYKEEP_MAC_SIGN_IDENTITY:-}" || "${CI:-}" != true ) ]]; then
    signer=${KEYKEEP_MAC_SIGN_IDENTITY:-}
    if [[ -z "$signer" ]]; then
        signer=$(security find-identity -v -p codesigning | awk '/"Apple Development:/ {print $2}')
    fi
    if [[ -z "$signer" || "$signer" == *$'\n'* || "$signer" == "-" ]]; then
        echo "Для локальной сборки выберите сертификат через KEYKEEP_MAC_SIGN_IDENTITY." >&2
        exit 1
    fi
fi
codesign --force --sign "$signer" "$app"
codesign --verify --strict "$app"
if [[ -n "$probe" ]]; then
    "$app/Contents/MacOS/KeyKeep"
elif [[ "${CI:-}" == true ]]; then
    mkdir -p target/macos
    ditto "$app" target/macos/KeyKeep.app
else
    /usr/bin/rsync -a --checksum --delete "$app/" /Applications/KeyKeep.app/
    codesign --verify --deep --strict /Applications/KeyKeep.app
    "$registry" -f /Applications/KeyKeep.app
    echo /Applications/KeyKeep.app
fi
