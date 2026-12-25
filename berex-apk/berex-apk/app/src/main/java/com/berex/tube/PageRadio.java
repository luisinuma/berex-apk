package com.berex.tube;

import android.app.Activity;
import android.graphics.Color;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Abre dentro de la app la página de una emisora. Mientras su reproductor arranca, se anota la
 * dirección del audio; si no se consigue, la radio se escucha desde la misma página.
 * La página es de terceros: este WebView no tiene acceso al puente "Android" ni a la app.
 */
final class PageRadio {
    interface Listener {
        void found(String url);
        void closed();
    }

    private final Activity activity;
    private final Listener listener;
    private LinearLayout panel;
    private WebView page;
    private ExecutorService checks;
    private final Set<String> tried = new HashSet<>();
    private boolean capture;
    private String title = "";

    PageRadio(Activity activity, Listener listener) {
        this.activity = activity;
        this.listener = listener;
    }

    boolean active() { return panel != null; }
    boolean showing() { return panel != null && panel.getVisibility() == View.VISIBLE; }
    void show() { if (panel != null) panel.setVisibility(View.VISIBLE); }
    void hide() { if (panel != null) panel.setVisibility(View.INVISIBLE); }

    void open(String address, String name, boolean findAudio) {
        stop();
        if (!address.matches("(?i)https?://.+")) return;
        capture = findAudio;
        title = name;
        checks = Executors.newFixedThreadPool(2);

        panel = new LinearLayout(activity);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setBackgroundColor(0xFF07090D);
        panel.setClickable(true);

        LinearLayout bar = new LinearLayout(activity);
        TextView hint = new TextView(activity);
        hint.setText(name + "\nSi no suena sola, toca ▶ en la página");
        hint.setTextColor(Color.WHITE);
        hint.setPadding(24, 12, 12, 12);
        bar.addView(hint, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        bar.addView(button("Ocultar", v -> hide()));
        bar.addView(button("Cerrar", v -> { stop(); listener.closed(); }));
        panel.addView(bar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        page = new MainActivity.BackgroundWebView(activity);
        WebSettings settings = page.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        page.setWebViewClient(new Watch());
        panel.addView(page, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        activity.addContentView(panel, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        KeepAliveService.update(true, title);
        page.loadUrl(address);
    }

    private Button button(String text, View.OnClickListener action) {
        Button b = new Button(activity);
        b.setText(text);
        b.setOnClickListener(action);
        return b;
    }

    void stop() {
        if (panel == null) return;
        ((ViewGroup) panel.getParent()).removeView(panel);
        page.loadUrl("about:blank");
        page.destroy();
        checks.shutdownNow();
        tried.clear();
        panel = null;
        page = null;
        KeepAliveService.update(false, title);
    }

    /** Cada dirección parecida a una señal de radio se comprueba antes de usarla. */
    private void candidate(String url, boolean mediaRequest) {
        ExecutorService pool = checks;
        if (!capture || pool == null || pool.isShutdown()) return;
        if (!RadioFinder.looksLikeStream(url, mediaRequest)) return;
        synchronized (tried) {
            if (tried.size() >= 30 || !tried.add(url)) return;
        }
        try {
            pool.execute(() -> {
                if (!StationNet.live(url)) return;
                activity.runOnUiThread(() -> {
                    if (checks != pool || pool.isShutdown()) return; // ya se cerró o ya se encontró
                    stop();
                    listener.found(url);
                });
            });
        } catch (RuntimeException ignored) { }
    }

    private class Watch extends WebViewClient {
        @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            candidate(request.getUrl().toString(), request.getRequestHeaders().containsKey("Range"));
            return null; // la página carga normal
        }

        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            // sin abrir otras aplicaciones ni la tienda
            String url = request.getUrl().toString();
            return !url.matches("(?i)https?://.+") || "127.0.0.1".equals(request.getUrl().getHost());
        }

        @Override public void onPageFinished(WebView view, String url) {
            if (view != page) return;
            KeepAliveService.update(true, title);
            view.postDelayed(() -> {
                if (view != page) return;
                view.evaluateJavascript("(function(){var m=document.querySelectorAll('audio,video'),on=false;"
                        + "for(var i=0;i<m.length;i++){if(!m[i].paused)on=true;else{var p=m[i].play();if(p)p.catch(function(){});}}"
                        + "if(!on){var b=document.querySelector('button[aria-label*=\"lay\"],button[class*=\"play\"],div[class*=\"jp-play\"],[id=\"play\"],[class*=\"btn-play\"],[class*=\"play-button\"]');"
                        + "if(b&&!b.getAttribute('href'))b.click();}})()", null);
            }, 2500);
        }
    }
}
