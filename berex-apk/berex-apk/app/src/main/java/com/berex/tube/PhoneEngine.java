package com.berex.tube;

import android.content.Context;
import android.content.SharedPreferences;

import com.yausername.ffmpeg.FFmpeg;
import com.yausername.youtubedl_android.YoutubeDL;
import com.yausername.youtubedl_android.YoutubeDLRequest;
import com.yausername.youtubedl_android.YoutubeDLResponse;

import java.io.File;
import java.io.IOException;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

import kotlin.Unit;

/** yt-dlp y ffmpeg incluidos dentro de la APK. */
final class PhoneEngine implements Engine {
    private final Context context;
    private final CountDownLatch started = new CountDownLatch(1);
    private volatile boolean ok;

    PhoneEngine(Context context) {
        this.context = context.getApplicationContext();
        new Thread(this::prepare).start();
    }

    private void prepare() {
        try {
            YoutubeDL.getInstance().init(context);
            FFmpeg.getInstance().init(context);
            ok = true;
        } catch (Exception e) {
            android.util.Log.e("BerexTube", "No se pudo iniciar yt-dlp", e);
        } finally {
            started.countDown();
        }
        if (ok) update();
    }

    // YouTube cambia a menudo: yt-dlp se actualiza solo, como máximo una vez al día.
    private void update() {
        SharedPreferences prefs = context.getSharedPreferences("berex", Context.MODE_PRIVATE);
        if (System.currentTimeMillis() - prefs.getLong("updated", 0) < TimeUnit.DAYS.toMillis(1)) return;
        try {
            YoutubeDL.getInstance().updateYoutubeDL(context, YoutubeDL.UpdateChannel._STABLE);
            prefs.edit().putLong("updated", System.currentTimeMillis()).apply();
        } catch (Exception e) {
            android.util.Log.w("BerexTube", "No se pudo actualizar yt-dlp", e);
        }
    }

    // No bloquea: la búsqueda funciona mientras yt-dlp se prepara.
    @Override public boolean ready() {
        return started.getCount() > 0 || ok;
    }

    private boolean await() {
        try { started.await(120, TimeUnit.SECONDS); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
        return ok;
    }

    @Override public String run(String id, String url, List<String> options, Lines lines) throws Exception {
        if (!await()) throw new IOException("ERROR: no se pudo iniciar yt-dlp en este celular.");
        YoutubeDLRequest request = new YoutubeDLRequest(url);
        request.addOption("--cache-dir", new File(context.getCacheDir(), "yt-dlp").getAbsolutePath());
        request.addCommands(options);
        YoutubeDLResponse response = YoutubeDL.getInstance().execute(request, id, (progress, eta, line) -> {
            if (lines != null) lines.line(line);
            return Unit.INSTANCE;
        });
        return response.getOut();
    }

    @Override public void cancel(String id) {
        YoutubeDL.getInstance().destroyProcessById(id);
    }
}
