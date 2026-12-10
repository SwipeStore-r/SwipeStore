package com.swipestore.droid;

import android.app.Activity;
import android.os.Bundle;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

// One screen: the SwipeStore site inside a WebView. The back button walks the
// web history first, so a visitor never drops out of the app by accident.
public class MainActivity extends Activity {
    private static final String HOME = "https://swiipestore.vercel.app/";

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
