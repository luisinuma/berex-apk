package com.berex.tube;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.DocumentsContract;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Estados de WhatsApp: el usuario autoriza una sola vez la carpeta y la app copia a su caché
 * las fotos y videos de estado que WhatsApp ya descargó en el celular.
 */
final class Statuses {
    /** Carpeta de la caché de descargas donde quedan las copias (formato que acepta /files/). */
    static final String JOB = "00000000-0000-0000-0000-000000000057";
    private static final String STORAGE = "com.android.externalstorage.documents";

    private final Context context;
    private final File folder;

    Statuses(Context context) {
        this.context = context;
        folder = new File(new File(context.getCacheDir(), "downloads"), JOB);
    }

    private SharedPreferences saved() { return context.getSharedPreferences("estados", Context.MODE_PRIVATE); }

    /** Selector de Android abierto directamente en la carpeta de estados. */
    static Intent picker(boolean business) {
        String app = business ? "com.whatsapp.w4b" : "com.whatsapp";
        String name = business ? "WhatsApp Business" : "WhatsApp";
        String path = (Build.VERSION.SDK_INT >= 29 ? "Android/media/" + app + "/" : "") + name + "/Media/.Statuses";
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        if (Build.VERSION.SDK_INT >= 26) {
            intent.putExtra(DocumentsContract.EXTRA_INITIAL_URI, DocumentsContract.buildDocumentUri(STORAGE, "primary:" + path));
        }
        return intent;
    }

    /** Guarda el permiso. Devuelve false si en la carpeta elegida no están los estados. */
    boolean allow(Uri tree, boolean business) {
        context.getContentResolver().takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION);
        if (statusFolder(tree, DocumentsContract.getTreeDocumentId(tree), 0) == null) return false;
        saved().edit().putString(business ? "business" : "normal", tree.toString()).apply();
        return true;
    }

    private static final class Item {
        String id, name, type;
        long time, size;
    }

    private List<Item> children(Uri tree, String documentId) {
        List<Item> result = new ArrayList<>();
        String[] columns = {DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE, DocumentsContract.Document.COLUMN_LAST_MODIFIED,
                DocumentsContract.Document.COLUMN_SIZE};
        Uri list = DocumentsContract.buildChildDocumentsUriUsingTree(tree, documentId);
        try (Cursor c = context.getContentResolver().query(list, columns, null, null, null)) {
            while (c != null && c.moveToNext()) {
                Item item = new Item();
                item.id = c.getString(0);
                item.name = String.valueOf(c.getString(1));
                item.type = String.valueOf(c.getString(2));
                item.time = c.getLong(3);
                item.size = c.getLong(4);
                result.add(item);
            }
        } catch (RuntimeException ignored) { } // carpeta borrada o permiso retirado
        return result;
    }

    /** La carpeta ".Statuses": la elegida o una que esté dentro (si eligieron WhatsApp o Media). */
    private String statusFolder(Uri tree, String documentId, int depth) {
        if (documentId.endsWith(".Statuses")) return documentId;
        if (depth > 4) return null;
        for (Item item : children(tree, documentId)) {
            if (!DocumentsContract.Document.MIME_TYPE_DIR.equals(item.type)) continue;
            if (!item.name.equals(".Statuses") && !item.name.matches("(?i)com\\.whatsapp(\\.w4b)?|WhatsApp( Business)?|Media")) continue;
            String found = item.name.equals(".Statuses") ? item.id : statusFolder(tree, item.id, depth + 1);
            if (found != null) return found;
        }
        return null;
    }

    /** Copia lo nuevo, borra lo que ya venció y devuelve la lista. Se llama fuera del hilo de pantalla. */
    synchronized JSONObject load() throws JSONException {
        List<Item> all = new ArrayList<>();
        List<Uri> trees = new ArrayList<>();
        boolean connected = false;
        for (String key : new String[]{"normal", "business"}) {
            String address = saved().getString(key, null);
            if (address == null) continue;
            Uri tree = Uri.parse(address);
            String documentId = statusFolder(tree, DocumentsContract.getTreeDocumentId(tree), 0);
            if (documentId == null) continue;
            connected = true;
            for (Item item : children(tree, documentId)) {
                if (!item.type.startsWith("image/") && !item.type.startsWith("video/")) continue;
                all.add(item);
                trees.add(tree);
            }
        }
        folder.mkdirs();
        Set<String> keep = new HashSet<>();
        List<JSONObject> rows = new ArrayList<>();
        for (int i = 0; i < all.size(); i++) {
            Item item = all.get(i);
            String name = item.name.replaceAll("[^\\w.-]", "_").replaceAll("^\\.+", "");
            if (name.isEmpty()) continue;
            File copy = new File(folder, name);
            if (!copy.isFile() || copy.length() != item.size) {
                File part = new File(folder, "." + name);
                Uri file = DocumentsContract.buildDocumentUriUsingTree(trees.get(i), item.id);
                try (InputStream in = context.getContentResolver().openInputStream(file); OutputStream out = new FileOutputStream(part)) {
                    byte[] buffer = new byte[64 * 1024];
                    for (int n; (n = in.read(buffer)) > 0; ) out.write(buffer, 0, n);
                } catch (IOException | RuntimeException e) {
                    part.delete();
                    continue;
                }
                copy.delete();
                part.renameTo(copy);
            }
            keep.add(name);
            rows.add(new JSONObject().put("url", "/files/" + JOB + "/" + name).put("video", item.type.startsWith("video/")).put("time", item.time));
        }
        File[] old = folder.listFiles();
        if (old != null) for (File f : old) if (!keep.contains(f.getName())) f.delete();
        Collections.sort(rows, (a, b) -> Long.compare(b.optLong("time", 0), a.optLong("time", 0)));
        JSONArray items = new JSONArray();
        for (JSONObject row : rows) items.put(row);
        return new JSONObject().put("connected", connected).put("items", items);
    }
}
