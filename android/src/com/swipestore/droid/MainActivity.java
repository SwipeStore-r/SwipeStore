package com.swipestore.droid;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.ShortcutInfo;
import android.content.pm.ShortcutManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.drawable.Icon;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Collections;
import java.util.List;

// One screen: the SwipeDroid store inside a WebView. The back button walks the
// web history first, so a visitor never drops out of the app by accident.
//
// An installed app also gets a launcher shortcut, so it sits on the home screen
// like an app from Google Play. The shortcut opens that one app full screen.
// The page can read the shortcuts back, so an app that the user deletes from
// the home screen also leaves the SwipeDroid Library. Android keeps a pinned
// icon when the user removes the app: only the user can delete that icon.
public class MainActivity extends Activity {
    private static final String SITE = "https://swiipestore.vercel.app/";
    private static final String HOME = SITE + "swipedroid.html";
    private static final String APP_PAGE = SITE + "swipedroid-app.html";
    private static final String SHORTCUT_PREFIX = "swipedroid:";

    private WebView view;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);

        view = new WebView(this);
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);

        // The store page reads this name to know it runs on the phone, so it asks
        // the phone permission instead of the desktop one. SwipeDroid does not
        // update itself: it always loads the page, so no updater runs here.
        String version = "";
        try {
            version = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (Exception err) {
            version = "";
        }
        settings.setUserAgentString(settings.getUserAgentString() + " SwipeDroid/" + version);

        view.addJavascriptInterface(new Phone(), "SwipeDroidPhone");
        view.setWebViewClient(new WebViewClient());
        openFrom(getIntent());
        setContentView(view);
    }

    // A launcher shortcut carries the app address, so the phone opens that app
    // and not the store.
    private void openFrom(Intent intent) {
        String url = intent == null ? null : intent.getStringExtra("appUrl");
        if (url != null && url.startsWith("https://")) {
            String name = intent.getStringExtra("appName");
            String icon = intent.getStringExtra("appIcon");
            view.loadUrl(APP_PAGE +
                "?url=" + Uri.encode(url) +
                "&name=" + Uri.encode(name == null ? "" : name) +
                "&icon=" + Uri.encode(icon == null ? "" : icon));
            return;
        }
        view.loadUrl(HOME);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        openFrom(intent);
    }

    // Coming back from the home screen is the moment an app may be gone, so the
    // store checks its shortcuts again.
    @Override
    protected void onResume() {
        super.onResume();
        if (view != null) {
            view.evaluateJavascript("window.swipeDroidRecheck && window.swipeDroidRecheck()", null);
        }
    }

    @Override
    public void onBackPressed() {
        if (view != null && view.canGoBack()) {
            view.goBack();
            return;
        }
        super.onBackPressed();
    }

    // The bridge the store page calls. Android only pins shortcuts from 8.0 on,
    // so an older phone keeps the apps in its Library alone.
    private class Phone {
        @JavascriptInterface
        public String install(String id, String name, String url, String iconUrl) {
            if (Build.VERSION.SDK_INT < 26 || id == null || id.isEmpty()) return "unsupported";
            final String appId = id;
            final String appName = name == null || name.isEmpty() ? "SwipeDroid app" : name;
            final String appUrl = url;
            final String appIcon = iconUrl == null ? "" : iconUrl;

            final ShortcutManager manager = getSystemService(ShortcutManager.class);
            if (manager == null || !manager.isRequestPinShortcutSupported()) return "unsupported";

            // A launcher icon is a picture; fetch it away from the screen thread.
            new Thread(new Runnable() {
                @Override
                public void run() {
                    final Bitmap bitmap = loadIcon(appIcon);
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            try {
                                Intent open = new Intent(MainActivity.this, MainActivity.class)
                                    .setAction(Intent.ACTION_VIEW)
                                    .putExtra("appUrl", appUrl)
                                    .putExtra("appName", appName)
                                    .putExtra("appIcon", appIcon);

                                Icon icon;
                                if (bitmap != null) {
                                    icon = Icon.createWithBitmap(bitmap);
                                } else {
                                    icon = Icon.createWithResource(MainActivity.this, getApplicationInfo().icon);
                                }

                                ShortcutInfo.Builder builder = new ShortcutInfo.Builder(MainActivity.this, SHORTCUT_PREFIX + appId)
                                    .setShortLabel(appName)
                                    .setLongLabel(appName)
                                    .setIcon(icon)
                                    .setIntent(open);

                                if (Build.VERSION.SDK_INT >= 30) builder.setLongLived(true);
                                ShortcutInfo shortcut = builder.build();

                                manager.requestPinShortcut(shortcut, null);
                            } catch (Exception err) {
                                // The phone refused; the app stays in the Library.
                            }
                        }
                    });
                }
            }).start();

            return "pinned";
        }

        @JavascriptInterface
        public boolean remove(String id) {
            if (Build.VERSION.SDK_INT < 25 || id == null || id.isEmpty()) return false;
            ShortcutManager manager = getSystemService(ShortcutManager.class);
            if (manager == null) return false;

            List<String> keys = Collections.singletonList(SHORTCUT_PREFIX + id);
            try {
                if (Build.VERSION.SDK_INT >= 30) manager.removeLongLivedShortcuts(keys);
                else manager.removeDynamicShortcuts(keys);
            } catch (Exception err) {
                // A pinned icon belongs to the launcher. Android does not let the
                // app delete it.
            }
            // The icon stays on the home screen. Disabling it stops it from
            // opening the app, and Android shows this message if the user taps it.
            try {
                manager.disableShortcuts(keys, "Removed from SwipeDroid");
            } catch (Exception err) {
                // Nothing else to try.
            }
            return true;
        }

        // The apps that still sit on the home screen, as a JSON list of ids.
        // An empty answer means the phone has no shortcut support at all.
        @JavascriptInterface
        public String installedIds() {
            if (Build.VERSION.SDK_INT < 25) return "";
            ShortcutManager manager = getSystemService(ShortcutManager.class);
            if (manager == null) return "";

            JSONArray ids = new JSONArray();
            try {
                for (ShortcutInfo shortcut : manager.getPinnedShortcuts()) {
                    String key = shortcut.getId();
                    if (key != null && key.startsWith(SHORTCUT_PREFIX)) {
                        ids.put(key.substring(SHORTCUT_PREFIX.length()));
                    }
                }
            } catch (Exception err) {
                return "";
            }
            return ids.toString();
        }
    }

    // The app icon becomes the launcher icon. A missing or broken picture falls
    // back to the SwipeDroid icon.
    private Bitmap loadIcon(String iconUrl) {
        if (iconUrl == null || !iconUrl.startsWith("https://")) return null;
        HttpURLConnection connection = null;
        try {
            URL url = new URL(iconUrl);
            connection = (HttpURLConnection) url.openConnection();
            connection.setConnectTimeout(6000);
            connection.setReadTimeout(6000);
            connection.setInstanceFollowRedirects(true);
            connection.setRequestProperty("User-Agent", "SwipeDroid");

            try (InputStream stream = connection.getInputStream()) {
                Bitmap bitmap = BitmapFactory.decodeStream(stream);
                if (bitmap == null) return null;
                if (bitmap.getWidth() > 192 || bitmap.getHeight() > 192) {
                    bitmap = Bitmap.createScaledBitmap(bitmap, 192, 192, true);
                }
                return bitmap;
            }
        } catch (Exception err) {
            return null;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }
}
