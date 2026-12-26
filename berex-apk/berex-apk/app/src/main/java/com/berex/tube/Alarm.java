package com.berex.tube;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.Calendar;

/** Despertador diario: suena el tono de alarma, se abre la app y el locutor saluda. */
final class Alarm {
    static final String EXTRA = "alarm";
    static final String STOP = "com.berex.tube.ALARM_STOP";
    private static final int ID = 71;

    static SharedPreferences saved(Context context) {
        return context.getSharedPreferences("alarm", Context.MODE_PRIVATE);
    }

    /** Próxima vez que toca esa hora: hoy si aún no pasó; si no, mañana. */
    static long next(int hour, int minute, long now) {
        Calendar c = Calendar.getInstance();
        c.setTimeInMillis(now);
        c.set(Calendar.HOUR_OF_DAY, hour);
        c.set(Calendar.MINUTE, minute);
        c.set(Calendar.SECOND, 0);
        c.set(Calendar.MILLISECOND, 0);
        if (c.getTimeInMillis() <= now) c.add(Calendar.DAY_OF_MONTH, 1);
        return c.getTimeInMillis();
    }

    /** Devuelve "" si quedó activado, o el motivo por el que no se pudo. */
    static String set(Context context, int hour, int minute, String source) {
        if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return "Hora no válida.";
        if (!((NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE)).areNotificationsEnabled()) {
            return "Primero activa las notificaciones de BEREX TUBE en Ajustes del celular.";
        }
        saved(context).edit().putInt("hour", hour).putInt("minute", minute)
                .putString("source", "music".equals(source) ? "music" : "radio").putInt("on", 1).apply();
        if (schedule(context)) return "";
        saved(context).edit().putInt("on", 0).apply();
        return "El celular no permite alarmas exactas. Actívalas en Ajustes, en BEREX TUBE.";
    }

    static boolean schedule(Context context) {
        SharedPreferences s = saved(context);
        if (s.getInt("on", 0) != 1) return false;
        AlarmManager alarms = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (Build.VERSION.SDK_INT >= 31 && !alarms.canScheduleExactAlarms()) return false;
        long when = next(s.getInt("hour", 6), s.getInt("minute", 0), System.currentTimeMillis());
        alarms.setAlarmClock(new AlarmManager.AlarmClockInfo(when, open(context)), fire(context));
        return true;
    }

    static void off(Context context) {
        saved(context).edit().putInt("on", 0).apply();
        ((AlarmManager) context.getSystemService(Context.ALARM_SERVICE)).cancel(fire(context));
        quiet(context);
    }

    static String state(Context context) {
        SharedPreferences s = saved(context);
        boolean full = Build.VERSION.SDK_INT < 34
                || ((NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE)).canUseFullScreenIntent();
        try {
            return new JSONObject().put("on", s.getInt("on", 0) == 1).put("hour", s.getInt("hour", 6))
                    .put("minute", s.getInt("minute", 0)).put("source", s.getString("source", "radio"))
                    .put("opensAlone", full).toString();
        } catch (JSONException e) {
            return "{}";
        }
    }

    private static PendingIntent fire(Context context) {
        return PendingIntent.getBroadcast(context, ID, new Intent(context, AlarmReceiver.class),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private static PendingIntent open(Context context) {
        Intent intent = new Intent(context, MainActivity.class).putExtra(EXTRA, true)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(context, ID, intent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    /** El tono de alarma, hasta que la app empiece a sonar o la persona lo apague. */
    static void ring(Context context) {
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        Uri tone = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
        AudioAttributes use = new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build();
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel("alarm", "Despertador", NotificationManager.IMPORTANCE_HIGH);
            channel.setSound(tone, use);
            channel.enableVibration(true);
            manager.createNotificationChannel(channel);
        }
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(context, "alarm") : new Notification.Builder(context);
        PendingIntent stop = PendingIntent.getBroadcast(context, ID + 1,
                new Intent(context, AlarmReceiver.class).setAction(STOP), PendingIntent.FLAG_IMMUTABLE);
        builder.setContentTitle("Despertador BEREX TUBE").setContentText("Toca para escuchar")
                .setSmallIcon(android.R.drawable.ic_media_play).setCategory(Notification.CATEGORY_ALARM)
                .setVisibility(Notification.VISIBILITY_PUBLIC).setContentIntent(open(context))
                .setFullScreenIntent(open(context), true)
                .addAction(new Notification.Action.Builder(android.R.drawable.ic_media_pause, "Apagar", stop).build());
        if (Build.VERSION.SDK_INT >= 26) builder.setTimeoutAfter(10 * 60 * 1000L); // no suena para siempre
        else builder.setPriority(Notification.PRIORITY_MAX).setSound(tone, use);
        Notification notification = builder.build();
        notification.flags |= Notification.FLAG_INSISTENT; // el tono se repite
        manager.notify(ID, notification);
        audible(context);
    }

    static void quiet(Context context) {
        ((NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE)).cancel(ID);
    }

    /** Si el volumen de música está casi apagado, lo sube a la mitad para que se oiga la radio. */
    private static void audible(Context context) {
        try {
            AudioManager audio = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
            int half = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC) / 2;
            if (audio.getStreamVolume(AudioManager.STREAM_MUSIC) < half) audio.setStreamVolume(AudioManager.STREAM_MUSIC, half, 0);
        } catch (SecurityException ignored) { } // modo "No molestar"
    }
}
