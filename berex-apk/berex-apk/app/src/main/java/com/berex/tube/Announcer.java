package com.berex.tube;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;

import java.util.Locale;

/** La voz del Locutor DJ: usa la voz en español que trae el celular. Llamar desde el hilo principal. */
final class Announcer {
    interface Done { void done(int id, boolean ok); }

    private final Context context;
    private final Done done;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private TextToSpeech voice;
    private boolean ready;
    private String waiting; // lo que se pidió mientras la voz se preparaba
    private int waitingId;

    Announcer(Context context, Done done) {
        this.context = context;
        this.done = done;
    }

    void speak(String text, int id) {
        if (ready) {
            say(text, id);
            return;
        }
        waiting = text;
        waitingId = id;
        if (voice == null) voice = new TextToSpeech(context, status -> handler.post(() -> started(status)));
    }

    void stop() {
        waiting = null;
        if (ready) voice.stop();
    }

    void release() {
        ready = false;
        waiting = null;
        if (voice != null) voice.shutdown();
        voice = null;
    }

    private void started(int status) {
        if (voice == null) return;
        if (status != TextToSpeech.SUCCESS || !spanish()) {
            release();
            done.done(waitingId, false);
            return;
        }
        voice.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override public void onStart(String id) { }
            @Override public void onDone(String id) { done.done(Integer.parseInt(id), true); }
            @Override public void onError(String id) { done.done(Integer.parseInt(id), false); }
        });
        ready = true;
        if (waiting != null) say(waiting, waitingId);
        waiting = null;
    }

    private boolean spanish() {
        for (String country : new String[]{"PE", "US", "ES", "MX"}) {
            if (voice.setLanguage(new Locale("es", country)) >= TextToSpeech.LANG_AVAILABLE) return true;
        }
        return false;
    }

    private void say(String text, int id) {
        if (voice.speak(text, TextToSpeech.QUEUE_FLUSH, null, String.valueOf(id)) != TextToSpeech.SUCCESS) done.done(id, false);
    }
}
