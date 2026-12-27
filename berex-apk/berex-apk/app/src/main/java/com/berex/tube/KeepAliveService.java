package com.berex.tube;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.drawable.Icon;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/** Mantiene la música con la pantalla apagada y pone los controles en la pantalla de bloqueo. */
public class KeepAliveService extends Service {
    interface Commands { void command(String name); }

    static volatile Commands commands;
    private static volatile KeepAliveService running;
    private static boolean playing;
    private static String title = "BEREX TUBE";
    private static String artist = "BEREX TUBE";
    private static String artUrl = "";
    private static long position = -1, duration = -1; // en milisegundos; -1 = en vivo
    private static float speed = 1f;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable release = this::releaseLocks;
    private MediaSession session;
    private PowerManager.WakeLock wake;
    private WifiManager.WifiLock wifi;
    private Bitmap cover, art; // portada de la app y la de lo que suena
    private String artOf = "";

    /** La pantalla de la app avisa qué está sonando. */
    static void update(boolean isPlaying, String name) {
        new Handler(Looper.getMainLooper()).post(() -> {
            playing = isPlaying;
            if (name != null && !name.isEmpty()) title = name;
            KeepAliveService service = running;
            if (service != null) service.refresh();
        });
    }

    /** Quién canta, su imagen y por dónde va, para el reproductor de las notificaciones. */
    static void details(String who, String image, double at, double total, double rate) {
        new Handler(Looper.getMainLooper()).post(() -> {
            artist = who == null || who.isEmpty() ? "BEREX TUBE" : who;
            artUrl = image == null || !image.startsWith("http") ? "" : image;
            duration = total > 0 ? (long) (total * 1000) : -1;
            position = total > 0 ? (long) (at * 1000) : -1;
            speed = rate > 0 ? (float) rate : 1f;
        });
    }

    /* Mientras la app sigue viva (aunque no esté a la vista) busca versiones nuevas cada 3 minutos
       y al desbloquear el celular; las tareas de Android solas pueden tardar mucho. */
    private long looked;
    private final Runnable watch = new Runnable() {
        @Override public void run() {
            look();
            handler.postDelayed(this, 3 * 60 * 1000L);
        }
    };
    private final BroadcastReceiver unlocked = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) { look(); }
    };

    private void look() {
        long now = SystemClock.elapsedRealtime();
        if (looked != 0 && now - looked < 60_000) return;
        looked = now;
        Context app = getApplicationContext();
        new Thread(() -> Updates.notifyIfNew(app)).start(); // avisa una sola vez por versión
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public void onCreate() {
        super.onCreate();
        session = new MediaSession(this, "berex");
        session.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { send("play"); }
            @Override public void onPause() { send("pause"); }
            @Override public void onSkipToNext() { send("next"); }
            @Override public void onSkipToPrevious() { send("prev"); }
            @Override public void onSeekTo(long to) { send("seek:" + to / 1000.0); }
        });
        session.setActive(true);
        try (InputStream in = getAssets().open("web/banner.jpg")) {
            cover = BitmapFactory.decodeStream(in);
        } catch (IOException e) {
            cover = null;
        }
        wake = ((PowerManager) getSystemService(POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "berex:music");
        wake.setReferenceCounted(false);
        wifi = ((WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE))
                .createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "berex:music");
        wifi.setReferenceCounted(false);
        if (Build.VERSION.SDK_INT >= 26) {
            getSystemService(NotificationManager.class)
                    .createNotificationChannel(new NotificationChannel("play", "Reproducción", NotificationManager.IMPORTANCE_LOW));
        }
        running = this;
        registerReceiver(unlocked, new IntentFilter(Intent.ACTION_USER_PRESENT));
        handler.postDelayed(watch, 60_000);
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (Build.VERSION.SDK_INT >= 29) startForeground(1, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        else startForeground(1, notification());
        String command = intent == null ? null : intent.getStringExtra("command");
        if (command != null) send(command);
        refresh();
        return START_NOT_STICKY;
    }

    @Override public void onDestroy() {
        running = null;
        handler.removeCallbacks(release);
        handler.removeCallbacks(watch);
        unregisterReceiver(unlocked);
        releaseLocks();
        session.release();
        super.onDestroy();
    }

    @Override public void onTaskRemoved(Intent rootIntent) { stopSelf(); }

    private void send(String name) {
        Commands target = commands;
        if (target != null) target.command(name);
    }

    private void releaseLocks() {
        if (wake.isHeld()) wake.release();
        if (wifi.isHeld()) wifi.release();
    }

    private void refresh() {
        handler.removeCallbacks(release);
        if (playing) {
            wake.acquire(6 * 60 * 60 * 1000L);
            wifi.acquire();
        } else {
            handler.postDelayed(release, 60_000); // margen para pasar de una canción a otra
        }
        if (!artUrl.equals(artOf)) loadArt(artUrl);
        Bitmap picture = art != null ? art : cover;
        MediaMetadata.Builder data = new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, artist)
                .putLong(MediaMetadata.METADATA_KEY_DURATION, duration);
        if (picture != null) data.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, picture);
        session.setMetadata(data.build());
        session.setPlaybackState(new PlaybackState.Builder()
                .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE
                        | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                        | (duration > 0 ? PlaybackState.ACTION_SEEK_TO : 0))
                .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
                        position < 0 ? PlaybackState.PLAYBACK_POSITION_UNKNOWN : position, playing ? speed : 0f)
                .build());
        getSystemService(NotificationManager.class).notify(1, notification());
    }

    // La imagen se baja aparte; mientras tanto se ve la portada de la app.
    private void loadArt(String address) {
        artOf = address;
        art = null;
        if (address.isEmpty()) return;
        new Thread(() -> {
            Bitmap found = download(address);
            handler.post(() -> {
                if (running != this || !address.equals(artOf) || found == null) return;
                art = found;
                refresh();
            });
        }).start();
    }

    private static Bitmap download(String address) {
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(address).openConnection();
            c.setConnectTimeout(6000);
            c.setReadTimeout(8000);
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            try (InputStream in = c.getInputStream()) {
                byte[] buffer = new byte[16 * 1024];
                for (int n; bytes.size() < 1_500_000 && (n = in.read(buffer)) > 0; ) bytes.write(buffer, 0, n);
            }
            byte[] data = bytes.toByteArray();
            BitmapFactory.Options size = new BitmapFactory.Options();
            size.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(data, 0, data.length, size);
            if (size.outWidth < 64 || size.outHeight < 64) return null; // muy chica: se vería borrosa
            BitmapFactory.Options options = new BitmapFactory.Options();
            options.inSampleSize = Math.max(1, Math.max(size.outWidth, size.outHeight) / 640);
            return BitmapFactory.decodeByteArray(data, 0, data.length, options);
        } catch (Exception e) {
            return null;
        }
    }

    private Notification.Action action(int icon, String label, String command, int code) {
        PendingIntent intent = PendingIntent.getService(this, code, new Intent(this, KeepAliveService.class).putExtra("command", command),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new Notification.Action.Builder(icon, label, intent).build();
    }

    private Notification notification() {
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, "play") : new Notification.Builder(this);
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        Bitmap picture = art != null ? art : cover;
        if (picture != null) builder.setLargeIcon(Icon.createWithBitmap(picture));
        builder.setContentTitle(title).setContentText(artist).setSmallIcon(android.R.drawable.ic_media_play)
                .setContentIntent(open).setOngoing(true).setVisibility(Notification.VISIBILITY_PUBLIC)
                .addAction(action(android.R.drawable.ic_media_previous, "Anterior", "prev", 1))
                .addAction(playing ? action(android.R.drawable.ic_media_pause, "Pausa", "pause", 2)
                        : action(android.R.drawable.ic_media_play, "Reproducir", "play", 3))
                .addAction(action(android.R.drawable.ic_media_next, "Siguiente", "next", 4))
                .setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken()).setShowActionsInCompactView(0, 1, 2));
        return builder.build();
    }
}
