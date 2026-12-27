package com.berex.tube;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Encuentra el audio en vivo de una radio a partir de su enlace o de su página web. */
final class RadioFinder {
    private static final String AGENT = "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36";
    private static final String END = "[^\"'\\s<>()\\\\]";
    // De lo más probable a lo menos probable.
    private static final Pattern[] AUDIO = {
            Pattern.compile("https?://stream\\.zeno\\.fm/[A-Za-z0-9]+"),
            Pattern.compile("https?://[A-Za-z0-9.-]+:\\d{4,5}(/" + END + "*)?"),
            Pattern.compile("https?://" + END + "+/(stream|listen|live|radio\\.mp3)\\b" + END + "*"),
            Pattern.compile("https?://" + END + "+\\.(m3u8|pls|m3u|aac|mp3)(\\?" + END + "*)?")
    };
    private static final Pattern FRAME = Pattern.compile("<iframe[^>]+src=[\"']([^\"']+)", Pattern.CASE_INSENSITIVE);
    private static final Pattern SCRIPT = Pattern.compile("<script[^>]+src=[\"']([^\"']+)", Pattern.CASE_INSENSITIVE);
    private static final Pattern PANEL = Pattern.compile("(?i)^https?://([A-Za-z0-9.-]+)(:\\d+)?/[^?]*\\?(.*&)?port=(\\d{4,5})");

    private final long deadline = System.currentTimeMillis() + 20_000;
    private String endless, finite; // en vivo (sin tamaño) o un archivo de audio suelto
    private final Set<String> seen = new HashSet<>();

    /** Devuelve la dirección del audio, o "" si no se encontró. */
    static String find(String address) {
        RadioFinder search = new RadioFinder();
        search.visit(address, 0);
        return search.endless != null ? search.endless : search.finite != null ? search.finite : "";
    }

    private static final Pattern FILES = Pattern.compile("(?i)\\.(js|css|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|json|html?|php|mp4|ts)$");
    private static final Pattern SIGNAL = Pattern.compile("(?i)(/;|/(stream|live|listen|radio)\\b|\\.(m3u8|aac|mp3|ogg)$)");

    /** ¿Esta petición de una página puede ser su señal de radio? */
    static boolean looksLikeStream(String address, boolean mediaRequest) {
        try {
            URL url = new URL(address);
            if (!url.getProtocol().startsWith("http") || "127.0.0.1".equals(url.getHost())) return false;
            String path = url.getPath();
            if (FILES.matcher(path).find()) return false;
            boolean ownPort = url.getPort() > 0 && url.getPort() != 80 && url.getPort() != 443;
            return mediaRequest || ownPort || url.getHost().startsWith("stream") || SIGNAL.matcher(path).find();
        } catch (MalformedURLException e) {
            return false;
        }
    }

    private void visit(String address, int depth) {
        if (endless != null || depth > 2 || seen.size() > 25 || System.currentTimeMillis() > deadline) return;
        if (!address.matches("(?i)https?://.+") || !seen.add(address)) return;
        // reproductores tipo "embed.php?port=9010": el audio sale por ese puerto
        Matcher panel = PANEL.matcher(address);
        if (panel.find()) {
            String host = panel.group(1) + ":" + panel.group(4);
            visit("https://" + host + "/stream", depth + 1);
            visit("http://" + host + "/;", depth + 1);
            if (endless != null) return;
        }
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(address).openConnection();
            c.setConnectTimeout(5000);
            c.setReadTimeout(5000);
            c.setRequestProperty("User-Agent", AGENT);
            if (c.getResponseCode() != 200) return;
            String type = String.valueOf(c.getContentType()).toLowerCase(Locale.ROOT);
            boolean list = type.contains("scpls") || type.contains("x-mpegurl") && !address.contains(".m3u8")
                    || address.matches("(?i)[^?]+\\.(pls|m3u)(\\?.*)?");
            if (!list && (type.startsWith("audio/") || type.startsWith("application/ogg") || type.contains("mpegurl"))) {
                if (c.getContentLengthLong() < 0 || type.contains("mpegurl")) endless = address;
                else if (finite == null) finite = address;
                return;
            }
            if (!list && !type.startsWith("text/") && !type.contains("json") && !type.contains("javascript")) return;
            String body = read(c).replace("\\/", "/").replace("&amp;", "&");
            for (Pattern pattern : AUDIO) {
                Matcher m = pattern.matcher(body);
                for (int tries = 0; tries < 6 && m.find(); tries++) visit(m.group(), depth + 1);
            }
            Matcher frame = FRAME.matcher(body);
            for (int tries = 0; tries < 4 && frame.find(); tries++) {
                visit(new URL(new URL(address), frame.group(1).replace("&amp;", "&")).toString(), depth + 1);
            }
            // páginas que arman el reproductor con su propio programa
            Matcher script = SCRIPT.matcher(body);
            for (int tries = 0; tries < 4 && script.find(); ) {
                URL file = new URL(new URL(address), script.group(1));
                if (!file.getHost().equals(new URL(address).getHost())) continue;
                tries++;
                visit(file.toString(), depth + 1);
            }
        } catch (Exception ignored) {
            // ese enlace no responde: se prueba con el siguiente
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private static String read(HttpURLConnection c) throws IOException {
        ByteArrayOutputStream result = new ByteArrayOutputStream();
        try (InputStream in = c.getInputStream()) {
            byte[] buffer = new byte[16 * 1024];
            for (int n; (n = in.read(buffer)) > 0 && result.size() < 1_500_000; ) result.write(buffer, 0, n);
        }
        return new String(result.toByteArray(), StandardCharsets.UTF_8);
    }
}
