package com.berex.tube;

import android.app.Activity;
import android.content.pm.ActivityInfo;
import android.graphics.Color;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * Plataformas oficiales de películas (ViX, Pluto TV, Plex) dentro de la app.
 * Son páginas de terceros: este WebView no tiene el puente "Android".
 */
final class Platform {
    private final Activity activity;
    private LinearLayout panel;
    private WebView page;
    private View full;
    private WebChromeClient.CustomViewCallback fullDone;

    Platform(Activity activity) { this.activity = activity; }

    void open(String address, String name) {
        close();
        if (!address.startsWith("https://")) return;
        panel = new LinearLayout(activity);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setBackgroundColor(0xFF07090D);
        panel.setClickable(true);

        LinearLayout bar = new LinearLayout(activity);
        TextView title = new TextView(activity);
        title.setText(name);
        title.setTextColor(Color.WHITE);
        title.setPadding(24, 24, 12, 12);
        bar.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        Button leave = new Button(activity);
        leave.setText("Volver a BEREX");
        leave.setOnClickListener(v -> close());
        bar.addView(leave);
        panel.addView(bar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        page = new WebView(activity);
        WebSettings settings = page.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        page.setWebViewClient(new Stay());
        page.setWebChromeClient(new Video());
        panel.addView(page, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        activity.addContentView(panel, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        page.loadUrl(address);
    }

    /** Botón atrás: sale de pantalla completa, retrocede en la página o vuelve a la app. */
    boolean back() {
        if (panel == null) return false;
        if (full != null) leaveFull();
        else if (page.canGoBack()) page.goBack();
        else close();
        return true;
    }

    void close() {
        if (panel == null) return;
        leaveFull();
        ((ViewGroup) panel.getParent()).removeView(panel);
        page.loadUrl("about:blank");
        page.destroy();
        panel = null;
        page = null;
    }

    private void leaveFull() {
        if (full == null) return;
        ((ViewGroup) full.getParent()).removeView(full);
        full = null;
        panel.setVisibility(View.VISIBLE);
        activity.getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
        activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        fullDone.onCustomViewHidden();
    }

    private static class Stay extends WebViewClient {
        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            // sin saltar a la tienda ni a otras aplicaciones
            String url = request.getUrl().toString();
            return !url.startsWith("https://");
        }
    }

    private class Video extends WebChromeClient {
        @Override public void onShowCustomView(View view, CustomViewCallback callback) {
            if (full != null) { callback.onCustomViewHidden(); return; }
            full = view;
            fullDone = callback;
            view.setBackgroundColor(0xFF000000);
            activity.addContentView(view, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            panel.setVisibility(View.INVISIBLE);
            activity.getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
            activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
        }

        @Override public void onHideCustomView() { leaveFull(); }

        @Override public void onPermissionRequest(PermissionRequest request) {
            // solo la protección de contenido (DRM) que piden los reproductores de video
            for (String resource : request.getResources()) {
                if (PermissionRequest.RESOURCE_PROTECTED_MEDIA_ID.equals(resource)) {
                    request.grant(new String[]{resource});
                    return;
                }
            }
            request.deny();
        }
    }
}
