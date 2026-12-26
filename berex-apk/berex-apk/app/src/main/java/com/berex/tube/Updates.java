package com.berex.tube;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;

import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Avisa cuando en GitHub hay una versión más nueva que la instalada. */
final class Updates {
    private static final String RELEASES = "https://github.com/luisinuma/berex-apk/releases/latest";
    static final String APK = RELEASES + "/download/BerexTube.apk";
    private static final int JOB = 57;
    private static final String CHANNEL = "updates_sound";

    /** Número de la última versión publicada, o 0 si no se pudo saber. */
    static int latest() {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(RELEASES).openConnection();
            c.setConnectTimeout(8000);
            c.setReadTimeout(8000);
            c.setInstanceFollowRedirects(false); // la respuesta dice a qué versión saltar: .../tag/v25
            return number(c.getHeaderField("Location"));
        } catch (IOException e) {
            return 0;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    static int number(String address) {
        Matcher m = Pattern.compile("/tag/v(\\d{1,7})$").matcher(String.valueOf(address));
        return m.find() ? Integer.parseInt(m.group(1)) : 0;
    }

    static int installed(Context context) {
        try {
            return context.getPackageManager().getPackageInfo(context.getPackageName(), 0).versionCode;
        } catch (Exception e) {
            return Integer.MAX_VALUE; // sin saber la versión no se avisa nada
        }
    }

    /** Android revisa cada 6 horas aunque la app esté cerrada (puede retrasarlo para ahorrar batería). */
    static void schedule(Context context) {
        JobScheduler jobs = (JobScheduler) context.getSystemService(Context.JOB_SCHEDULER_SERVICE);
        if (jobs == null || jobs.getPendingJob(JOB) != null) return;
        jobs.schedule(new JobInfo.Builder(JOB, new ComponentName(context, UpdateJob.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPeriodic(6 * 60 * 60 * 1000L)
                .setPersisted(true)
                .build());
    }

    /** Notificación del celular, una sola vez por cada versión. */
    static void notifyIfNew(Context context) {
        int version = latest();
        SharedPreferences saved = context.getSharedPreferences("updates", Context.MODE_PRIVATE);
        if (version <= installed(context) || version == saved.getInt("notified", 0)) return;
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (!manager.areNotificationsEnabled()) return; // se intentará de nuevo si las activa
        if (Build.VERSION.SDK_INT >= 26) {
            // Un canal creado no se puede cambiar: se estrena otro, que suena, vibra y aparece arriba.
            manager.deleteNotificationChannel("updates");
            NotificationChannel channel = new NotificationChannel(CHANNEL, "Nuevas versiones", NotificationManager.IMPORTANCE_HIGH);
            channel.enableVibration(true); // el sonido es el de las notificaciones del celular
            manager.createNotificationChannel(channel);
        }
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(context, CHANNEL) : new Notification.Builder(context);
        if (Build.VERSION.SDK_INT < 26) builder.setDefaults(Notification.DEFAULT_SOUND | Notification.DEFAULT_VIBRATE).setPriority(Notification.PRIORITY_HIGH);
        PendingIntent download = PendingIntent.getActivity(context, JOB, new Intent(Intent.ACTION_VIEW, Uri.parse(APK)), PendingIntent.FLAG_IMMUTABLE);
        manager.notify(JOB, builder.setContentTitle("Nueva versión de BEREX TUBE")
                .setContentText("Toca para descargar la versión 1." + version)
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentIntent(download).setAutoCancel(true).build());
        saved.edit().putInt("notified", version).apply();
    }
}
