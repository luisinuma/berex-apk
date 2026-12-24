package com.berex.tube;

import java.util.List;

/** yt-dlp + ffmpeg. En Android lo implementa PhoneEngine. */
public interface Engine {
    interface Lines { void line(String text); }
    /** Ejecuta yt-dlp sobre una dirección y devuelve su salida. Lanza excepción si falla. */
    String run(String id, String url, List<String> options, Lines lines) throws Exception;
    void cancel(String id);
    boolean ready();
}
