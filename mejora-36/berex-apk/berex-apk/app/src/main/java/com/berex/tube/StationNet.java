package com.berex.tube;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Conexión con emisoras que el reproductor de la pantalla no abre solo, y sus logos. */
final class StationNet {
    // Muchos servidores de radio entregan una página web a los navegadores y el audio a los reproductores.
    private static final String PLAYER = "VLC/3.0.20 LibVLC/3.0.20";
    private static final String BROWSER = "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36";

    /** Sigue también los saltos entre http y https, que Java no sigue solo. */
    private static HttpURLConnection get(String address, String agent) throws IOException {
        URL url = new URL(address);
        for (int hop = 0; hop < 6; hop++) {
            if (!url.getProtocol().startsWith("http")) throw new IOException("enlace no válido");
            HttpURLConnection c = (HttpURLConnection) url.openConnection();
            c.setConnectTimeout(6000);
            c.setReadTimeout(12_000);
            c.setInstanceFollowRedirects(false);
            c.setRequestProperty("User-Agent", agent);
            int status = c.getResponseCode();
            if (status < 300 || status >= 400) return c;
            String next = c.getHeaderField("Location");
            c.disconnect();
            if (next == null) break;
            url = new URL(url, next);
        }
        throw new IOException("demasiados saltos");
    }

    private static String type(HttpURLConnection c) { return String.valueOf(c.getContentType()).toLowerCase(Locale.ROOT); }

    static boolean isHls(HttpURLConnection c) {
        return c.getURL().getPath().toLowerCase(Locale.ROOT).endsWith(".m3u8") || type(c).contains("vnd.apple.mpegurl");
    }

    /** Conexión ya abierta con el audio, o null si la emisora no responde. */
    static HttpURLConnection audio(String address) {
        HttpURLConnection c = attempt(address, 0);
        // certificado vencido o puerto sin https: es audio público, se prueba sin cifrar
        if (c == null && address.startsWith("https://")) c = attempt("http://" + address.substring(8), 0);
        return c;
    }

    /** Señal continua (no un archivo suelto como un anuncio o un aviso sonoro). */
    static boolean live(String address) {
        HttpURLConnection c = audio(address);
        if (c == null) return false;
        String type = type(c);
        boolean ok = isHls(c) || c.getContentLengthLong() < 0 && (type.startsWith("audio/") || type.contains("ogg"));
        c.disconnect();
        return ok;
    }

    private static HttpURLConnection attempt(String address, int depth) {
        if (depth > 2) return null;
        HttpURLConnection c = null;
        try {
            c = get(address, PLAYER);
            if (c.getResponseCode() != 200) { c.disconnect(); return null; }
            if (isHls(c)) return c;
            String type = type(c), path = c.getURL().getPath().toLowerCase(Locale.ROOT);
            if (path.endsWith(".pls") || path.endsWith(".m3u") || type.contains("scpls") || type.contains("mpegurl")) {
                Matcher m = Pattern.compile("https?://[^\\s\"'<>]+").matcher(text(c.getInputStream(), 20_000));
                c.disconnect();
                return m.find() ? attempt(m.group(), depth + 1) : null;
            }
            if (type.startsWith("text/")) { // Shoutcast antiguo: el audio está en "/;"
                c.disconnect();
                URL url = new URL(address);
                if (url.getPath().isEmpty() || url.getPath().equals("/")) return attempt(new URL(url, "/;").toString(), depth + 1);
                return null;
            }
            return c;
        } catch (Exception e) {
            if (c != null) c.disconnect();
            return null;
        }
    }

    /* ---------- logos ---------- */
    private static final Pattern[] ICONS = {
            Pattern.compile("<link[^>]+rel=[\"']apple-touch-icon[^>]*href=[\"']([^\"']+)", Pattern.CASE_INSENSITIVE),
            Pattern.compile("<meta[^>]+property=[\"']og:image[\"'][^>]*content=[\"']([^\"']+)", Pattern.CASE_INSENSITIVE),
            Pattern.compile("<link[^>]+rel=[\"'](?:shortcut )?icon[\"'][^>]*href=[\"']([^\"']+)", Pattern.CASE_INSENSITIVE),
            Pattern.compile("<link[^>]+href=[\"']([^\"']+)[\"'][^>]*rel=[\"'](?:shortcut icon|icon|apple-touch-icon)", Pattern.CASE_INSENSITIVE)
    };

    /** La imagen indicada o, si falla, el icono que anuncie la página de la emisora. */
    static byte[] logo(String icon, String page) {
        byte[] found = image(icon);
        if (found != null || page.isEmpty()) return found;
        try {
            HttpURLConnection c = get(page, BROWSER);
            if (c.getResponseCode() != 200) return null;
            URL base = c.getURL();
            String html = text(c.getInputStream(), 600_000);
            for (Pattern pattern : ICONS) {
                Matcher m = pattern.matcher(html);
                if (m.find()) {
                    found = image(new URL(base, m.group(1).replace("&amp;", "&")).toString());
                    if (found != null) return found;
                }
            }
            return image(new URL(base, "/favicon.ico").toString());
        } catch (Exception e) {
            return null;
        }
    }

    private static byte[] image(String address) {
        if (address.isEmpty()) return null;
        try {
            HttpURLConnection c = get(address, BROWSER);
            if (c.getResponseCode() != 200) return null;
            byte[] data = read(c.getInputStream(), 1_500_000);
            return imageType(data) == null ? null : data;
        } catch (Exception e) {
            return null;
        }
    }

    /** El tipo se reconoce por el contenido, no por lo que diga el servidor. */
    static String imageType(byte[] d) {
        if (d.length < 12 || d.length >= 1_500_000) return null;
        if ((d[0] & 255) == 0x89 && d[1] == 'P') return "image/png";
        if ((d[0] & 255) == 0xFF && (d[1] & 255) == 0xD8) return "image/jpeg";
        if (d[0] == 'G' && d[1] == 'I' && d[2] == 'F') return "image/gif";
        if (d[0] == 'R' && d[1] == 'I' && d[8] == 'W' && d[9] == 'E') return "image/webp";
        if (d[0] == 0 && d[1] == 0 && d[2] == 1 && d[3] == 0) return "image/x-icon";
        return null;
    }

    private static byte[] read(InputStream source, int limit) throws IOException {
        ByteArrayOutputStream result = new ByteArrayOutputStream();
        try (InputStream in = source) {
            byte[] buffer = new byte[16 * 1024];
            for (int n; result.size() < limit && (n = in.read(buffer)) > 0; ) result.write(buffer, 0, n);
        }
        return result.toByteArray();
    }

    private static String text(InputStream in, int limit) throws IOException {
        return new String(read(in, limit), StandardCharsets.UTF_8);
    }
}
