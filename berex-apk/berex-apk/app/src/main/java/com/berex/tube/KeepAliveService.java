package com.berex.tube;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

/** Mantiene la música con la pantalla apagada y pone los controles en la pantalla de bloqueo. */
public class KeepAliveService extends Service {
    interface Commands { void command(String name); }

    static volatile Commands commands;
    private static volatile KeepAliveService running;
    private static boolean playing;
    private static String title = "BEREX TUBE";

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable release = this::releaseLocks;
    private MediaSession session;
    private PowerManager.WakeLock wake;
    private WifiManager.WifiLock wifi;

    /** La pantalla de la app avisa qué está sonando. */
    static void update(boolean isPlaying, String name) {
        new Handler(Looper.getMainLooper()).post(() -> {
            playing = isPlaying;
            if (name != null && !name.isEmpty()) title = name;
            KeepAliveService service = running;
            if (service != null) service.refresh();
        });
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
        });
        session.setActive(true);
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
        session.setMetadata(new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, "BEREX TUBE").build());
        session.setPlaybackState(new PlaybackState.Builder()
                .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE
                        | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS)
                .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED, PlaybackState.PLAYBACK_POSITION_UNKNOWN, 1f)
                .build());
        getSystemService(NotificationManager.class).notify(1, notification());
    }

    private Notification.Action action(int icon, String label, String command, int code) {
        PendingIntent intent = PendingIntent.getService(this, code, new Intent(this, KeepAliveService.class).putExtra("command", command),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new Notification.Action.Builder(icon, label, intent).build();
    }

    private Notification notification() {
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, "play") : new Notification.Builder(this);
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        builder.setContentTitle(title).setContentText("BEREX TUBE").setSmallIcon(android.R.drawable.ic_media_play)
                .setContentIntent(open).setOngoing(true).setVisibility(Notification.VISIBILITY_PUBLIC)
                .addAction(action(android.R.drawable.ic_media_previous, "Anterior", "prev", 1))
                .addAction(playing ? action(android.R.drawable.ic_media_pause, "Pausa", "pause", 2)
                        : action(android.R.drawable.ic_media_play, "Reproducir", "play", 3))
                .addAction(action(android.R.drawable.ic_media_next, "Siguiente", "next", 4))
                .setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken()).setShowActionsInCompactView(0, 1, 2));
        return builder.build();
    }
}
