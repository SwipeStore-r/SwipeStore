#!/usr/bin/env bash
# Builds the SwipeDroid APK with the Android SDK tools the GitHub runner
# already has. One small WebView app does not need a Gradle project, so this
# script compiles, links, signs and checks the APK itself.
set -euo pipefail

cd "$(dirname "$0")/.."

VERSION=$(node -p "require('./package.json').version")
# 1.4.2 becomes 10402, so a newer APK can install over the old one.
VERSION_CODE=$(node -p "const v=require('./package.json').version.split('.').map(Number); v[0]*10000+v[1]*100+v[2]")
SDK=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}
if [ -z "$SDK" ] || [ ! -d "$SDK" ]; then
    echo "::error::ANDROID_HOME is not set, so the Android tools cannot be found"
    exit 1
fi

BUILD_TOOLS=$(find "$SDK/build-tools" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -1)
PLATFORM=$(find "$SDK/platforms" -mindepth 1 -maxdepth 1 -type d -name 'android-*' | sort -V | tail -1)
if [ -z "$BUILD_TOOLS" ] || [ -z "$PLATFORM" ]; then
    echo "::error::The runner has no Android build-tools or platform"
    exit 1
fi
ANDROID_JAR="$PLATFORM/android.jar"
echo "Using $BUILD_TOOLS and $PLATFORM for SwipeDroid $VERSION"

WORK=build/apk
rm -rf "$WORK" dist-android
mkdir -p "$WORK/classes" "$WORK/res/mipmap-xxxhdpi" dist-android

# assets/icon.png is the launcher icon, at the size a phone shows.
cp assets/icon.png "$WORK/res/mipmap-xxxhdpi/ic_launcher.png"

javac -nowarn -source 8 -target 8 -bootclasspath "$ANDROID_JAR" \
    -d "$WORK/classes" android/src/com/swipestore/droid/MainActivity.java

"$BUILD_TOOLS/d8" --release --lib "$ANDROID_JAR" --min-api 24 --output "$WORK" \
    $(find "$WORK/classes" -name '*.class')

"$BUILD_TOOLS/aapt2" compile --dir "$WORK/res" -o "$WORK/res.zip"
"$BUILD_TOOLS/aapt2" link -o "$WORK/unaligned.apk" \
    -I "$ANDROID_JAR" \
    --manifest android/AndroidManifest.xml \
    --min-sdk-version 24 \
    --target-sdk-version 34 \
    --version-code "$VERSION_CODE" \
    --version-name "$VERSION" \
    "$WORK/res.zip"

# aapt2 writes the resources and manifest; the code goes in beside them.
(cd "$WORK" && zip -q unaligned.apk classes.dex)

# Align first, sign second: signing after aligning keeps the package valid.
"$BUILD_TOOLS/zipalign" -f -p 4 "$WORK/unaligned.apk" "$WORK/aligned.apk"
"$BUILD_TOOLS/apksigner" sign \
    --ks android/swipedroid.p12 \
    --ks-type PKCS12 \
    --ks-key-alias swipedroid \
    --ks-pass pass:swipedroid \
    --key-pass pass:swipedroid \
    --out "dist-android/SwipeDroid-${VERSION}.apk" \
    "$WORK/aligned.apk"
"$BUILD_TOOLS/apksigner" verify "dist-android/SwipeDroid-${VERSION}.apk"

ls -la dist-android
