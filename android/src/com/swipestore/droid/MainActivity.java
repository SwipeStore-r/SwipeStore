package com.swipestore.droid;

import android.app.Activity;
import android.os.Bundle;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

// One screen: the SwipeDroid store inside a WebView. The back button walks the
// web history first, so a visitor never drops out of the app by accident.
public class MainActivity extends Activity {
    private static final String HOME = "https://swiipestore.vercel.app/swipedroid.html";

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

        view.setWebViewClient(new WebViewClient());
        view.loadUrl(HOME);
        setContentView(view);
    }

    @Override
    public void onBackPressed() {
        if (view != null && view.canGoBack()) {
            view.goBack();
            return;
        }
        super.onBackPressed();
    }
}
