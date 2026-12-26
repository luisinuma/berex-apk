package com.berex.tube;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Recibe la hora del despertador y vuelve a programarlo tras reiniciar o actualizar. */
public class AlarmReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        String action = intent == null ? null : intent.getAction();
        if (Alarm.STOP.equals(action)) {
            Alarm.quiet(context);
        } else if (Intent.ACTION_BOOT_COMPLETED.equals(action) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            Alarm.schedule(context);
        } else if (Alarm.saved(context).getInt("on", 0) == 1) {
            Alarm.ring(context);
            Alarm.schedule(context); // mañana a la misma hora
        }
    }
}
