package ru.navigator.dc;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Pattern;
import org.json.JSONException;
import org.json.JSONTokener;

@CapacitorPlugin(name = "DutyBackup")
public class DutyBackupPlugin extends Plugin {
    private static final int MAX_EXPORT_BYTES = 16 * 1024 * 1024;
    private static final int MAX_EXPORT_BASE64 = ((MAX_EXPORT_BYTES + 2) / 3) * 4;
    private static final String EXPORT_STAMP = "(?:0[1-9]|[12][0-9]|3[01])-(?:0[1-9]|1[0-2])-[0-9]{4}_"
        + "(?:[01][0-9]|2[0-3])-[0-5][0-9]-[0-5][0-9](?:-[1-9][0-9]{0,5})?";
    private static final Pattern BACKUP_FILENAME = Pattern.compile("копия-" + EXPORT_STAMP + "\\.json");
    private static final Pattern REPORT_FILENAME = Pattern.compile("дежурство-" + EXPORT_STAMP + "\\.(?:xlsx|pdf)");
    private final AtomicBoolean saving = new AtomicBoolean();

    @PluginMethod
    public void save(PluginCall call) {
        String filename = call.getString("filename");
        if (filename == null || !BACKUP_FILENAME.matcher(filename).matches()) {
            call.reject("Invalid backup filename");
            return;
        }
        openPicker(call, filename, "application/json");
    }

    @PluginMethod
    public void saveExport(PluginCall call) {
        String filename = call.getString("filename");
        if (filename == null || !REPORT_FILENAME.matcher(filename).matches()) {
            call.reject("Invalid report filename");
            return;
        }
        String mimeType = filename.endsWith(".pdf")
            ? "application/pdf"
            : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
        openPicker(call, filename, mimeType);
    }

    private void openPicker(PluginCall call, String filename, String mimeType) {
        if (!saving.compareAndSet(false, true)) {
            call.reject("A document is already being saved");
            return;
        }

        Intent picker = new Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(mimeType)
            .putExtra(Intent.EXTRA_TITLE, filename);
        bridge.executeOnMainThread(() -> {
            try {
                startActivityForResult(call, picker, "documentCreated");
            } catch (ActivityNotFoundException | IllegalStateException | SecurityException error) {
                saving.set(false);
                call.reject("Could not open the document picker");
            }
        });
    }

    @ActivityCallback
    private void documentCreated(PluginCall call, ActivityResult result) {
        if (call == null) {
            saving.set(false);
            return;
        }
        if (result.getResultCode() != Activity.RESULT_OK) {
            saving.set(false);
            call.resolve(new JSObject().put("saved", false));
            return;
        }
        Intent document = result.getData();
        Uri destination = document == null ? null : document.getData();
        if (destination == null) {
            saving.set(false);
            call.reject("No document destination selected");
            return;
        }

        // Read file contents from the web view so they stay out of Capacitor's argument logs.
        boolean export = "saveExport".equals(call.getMethodName());
        String expression = export ? "window.dcDutyExportContents" : "window.dcDutyBackupContents";
        bridge.eval(expression, value -> bridge.execute(() -> writeDocument(call, destination, value, export)));
    }

    private void writeDocument(PluginCall call, Uri destination, String value, boolean export) {
        try {
            if (export && value != null && value.length() > MAX_EXPORT_BASE64 + 2) {
                call.reject("Report exceeds the maximum export size");
                return;
            }
            Object snapshot = value == null ? null : new JSONTokener(value).nextValue();
            if (!(snapshot instanceof String contents)) {
                call.reject("Document contents are unavailable");
                return;
            }
            byte[] bytes = export ? Base64.decode(contents, Base64.NO_WRAP) : contents.getBytes(StandardCharsets.UTF_8);
            if (export && (bytes.length == 0 || bytes.length > MAX_EXPORT_BYTES)) {
                call.reject("Invalid report size");
                return;
            }
            try (OutputStream output = getContext().getContentResolver().openOutputStream(destination)) {
                if (output == null) throw new IOException("Document provider did not return an output stream");
                output.write(bytes);
            }
            call.resolve(new JSObject().put("saved", true));
        } catch (IOException | JSONException | IllegalArgumentException | SecurityException error) {
            call.reject("Could not write the document");
        } finally {
            saving.set(false);
        }
    }
}
