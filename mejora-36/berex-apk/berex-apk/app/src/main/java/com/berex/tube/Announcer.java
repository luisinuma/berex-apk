package com.berex.tube;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;

import java.io.File;
import java.util.Locale;

/** La voz del Locutor DJ: usa la voz en español que trae el celular. Llamar desde el hilo principal. */
final class Announcer {
    interface Done { void done(int id, boolean ok); }
    interface Saved { void saved(int id, boolean ok); }

    private final Context context;
    private final Done done;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private TextToSpeech voice;
    private boolean ready;
    private String waiting; // lo que se pidió mientras la voz se preparaba
    private int waitingId;
    private Runnable pendingFile;
    private Saved saved;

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
        prepare();
    }

    private void prepare() {
        if (voice == null) voice = new TextToSpeech(context, status -> handler.post(() -> started(status)));
    }

    /** Guarda la frase como audio, con el tono y la velocidad pedidos, para ponerle efectos. */
    void toFile(String text, float pitch, float speed, File file, int id, Saved done) {
        saved = done;
        Runnable work = () -> {
            voice.setPitch(pitch);
            voice.setSpeechRate(speed);
            if (voice.synthesizeToFile(text, null, file, "f" + id) != TextToSpeech.SUCCESS) done.saved(id, false);
        };
        if (ready) {
            work.run();
            return;
        }
        pendingFile = () -> {
            if (ready) work.run();
            else done.saved(id, false);
        };
        prepare();
    }

    void stop() {
        waiting = null;
        if (ready) voice.stop();
    }

    void release() {
        ready = false;
        waiting = null;
        pendingFile = null;
        if (voice != null) voice.shutdown();
        voice = null;
    }

    private void started(int status) {
        if (voice == null) return;
        if (status != TextToSpeech.SUCCESS || !spanish()) {
            Runnable file = pendingFile;
            boolean spoken = waiting != null;
            release();
            if (spoken) done.done(waitingId, false);
            if (file != null) file.run();
            return;
        }
        voice.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override public void onStart(String id) { }
            @Override public void onDone(String id) { finished(id, true); }
            @Override public void onError(String id) { finished(id, false); }
        });
        ready = true;
        if (waiting != null) say(waiting, waitingId);
        waiting = null;
        if (pendingFile != null) pendingFile.run();
        pendingFile = null;
    }

    private void finished(String id, boolean ok) {
        if (id.startsWith("f")) saved.saved(Integer.parseInt(id.substring(1)), ok);
        else done.done(Integer.parseInt(id), ok);
    }

    private boolean spanish() {
        for (String country : new String[]{"PE", "US", "ES", "MX"}) {
            if (voice.setLanguage(new Locale("es", country)) >= TextToSpeech.LANG_AVAILABLE) return true;
        }
        return false;
    }

    private void say(String text, int id) {
        voice.setPitch(1f);
        voice.setSpeechRate(1f);
        if (voice.speak(text, TextToSpeech.QUEUE_FLUSH, null, String.valueOf(id)) != TextToSpeech.SUCCESS) done.done(id, false);
    }
}
