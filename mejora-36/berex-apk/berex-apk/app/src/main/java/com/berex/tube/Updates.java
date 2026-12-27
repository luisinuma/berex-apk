package com.berex.tube;

import android.app.AlarmManager;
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

    private static final long EVERY = 15 * 60 * 1000L; // lo mínimo que permite Android
    static final String CHECK = "com.berex.tube.CHECK_UPDATE";

    /**
     * Revisar con la app cerrada, cada 15 minutos (Android puede retrasarlo para ahorrar batería).
     * Van dos relojes: la tarea periódica y una alarma que sí despierta con el celular en reposo.
     */
    static void schedule(Context context) {
        wakeLater(context);
        JobScheduler jobs = (JobScheduler) context.getSystemService(Context.JOB_SCHEDULER_SERVICE);
        if (jobs == null) return;
        JobInfo pending = jobs.getPendingJob(JOB);
        if (pending != null && pending.getIntervalMillis() == EVERY) return; // las versiones viejas revisaban cada 6 horas
        jobs.schedule(new JobInfo.Builder(JOB, new ComponentName(context, UpdateJob.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPeriodic(EVERY)
                .setPersisted(true)
                .build());
    }

    static void wakeLater(Context context) {
        AlarmManager alarms = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (alarms == null) return;
        PendingIntent check = PendingIntent.getBroadcast(context, JOB + 2,
                new Intent(context, AlarmReceiver.class).setAction(CHECK), PendingIntent.FLAG_IMMUTABLE);
        alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, System.currentTimeMillis() + EVERY, check);
    }

    static void notifyIfNew(Context context) { announce(context, latest()); }

    /** Notificación del celular, una sola vez por cada versión. */
    static synchronized boolean announce(Context context, int version) {
        SharedPreferences saved = context.getSharedPreferences("updates", Context.MODE_PRIVATE);
        if (version <= installed(context) || version == saved.getInt("notified", 0)) return false;
        PendingIntent download = PendingIntent.getActivity(context, JOB, new Intent(Intent.ACTION_VIEW, Uri.parse(APK)), PendingIntent.FLAG_IMMUTABLE);
        // si las notificaciones están apagadas no se marca: se intentará de nuevo cuando las active
        if (post(context, JOB, "Nueva versión de BEREX TUBE", "Toca para descargar la versión 1." + version, download)) {
            saved.edit().putInt("notified", version).apply();
            return true;
        }
        return false;
    }

    /** El sonido de notificación del celular, para la ventana flotante. Calla si está en silencio. */
    static void chime(Context context) {
        android.media.Ringtone tone = android.media.RingtoneManager.getRingtone(context,
                android.media.RingtoneManager.getDefaultUri(android.media.RingtoneManager.TYPE_NOTIFICATION));
        if (tone != null) tone.play();
    }

    private static boolean post(Context context, int id, String title, String text, PendingIntent tap) {
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (!manager.areNotificationsEnabled()) return false;
        if (Build.VERSION.SDK_INT >= 26) {
            // Un canal creado no se puede cambiar: se estrenó otro, que suena, vibra y aparece arriba.
            manager.deleteNotificationChannel("updates");
            NotificationChannel channel = new NotificationChannel(CHANNEL, "Nuevas versiones", NotificationManager.IMPORTANCE_HIGH);
            channel.enableVibration(true); // el sonido es el de las notificaciones del celular
            manager.createNotificationChannel(channel);
            if (manager.getNotificationChannel(CHANNEL).getImportance() == NotificationManager.IMPORTANCE_NONE) return false;
        }
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(context, CHANNEL) : new Notification.Builder(context);
        if (Build.VERSION.SDK_INT < 26) builder.setDefaults(Notification.DEFAULT_SOUND | Notification.DEFAULT_VIBRATE).setPriority(Notification.PRIORITY_HIGH);
        manager.notify(id, builder.setContentTitle(title)
                .setColor(0xFFE9B64A) // amarillo
                .setContentText(text)
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setLargeIcon(android.graphics.drawable.Icon.createWithResource(context, context.getApplicationInfo().icon)) // el de la app
                .setContentIntent(tap).setAutoCancel(true).build());
        return true;
    }
}
