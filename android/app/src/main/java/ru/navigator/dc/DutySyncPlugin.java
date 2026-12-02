package ru.navigator.dc;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONObject;
import org.json.JSONTokener;

@CapacitorPlugin(name = "DutySync")
public class DutySyncPlugin extends Plugin {
    private DutyPeerService service;

    @Override
    public void load() {
        service = new DutyPeerService(
            getContext().getApplicationContext(),
            value -> bridge.execute(() -> notifyListeners("status", new JSObject().put("value", value))),
            value -> bridge.execute(() -> notifyListeners("document", new JSObject().put("value", value)))
        );
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        run(call, service::getStatus);
    }

    @PluginMethod
    public void getDocument(PluginCall call) {
        run(call, () -> {
            JSONObject document = service.getDocument();
            return new JSObject().put("document", document == null ? JSONObject.NULL : document);
        });
    }

    @PluginMethod
    public void createInvite(PluginCall call) {
        run(call, () -> new JSObject().put("code", service.createInvite()));
    }

    @PluginMethod
    public void join(PluginCall call) {
        readValue(call, "window.dcDutySyncInvite", code -> service.join(code, call.getString("address")));
    }

    @PluginMethod
    public void search(PluginCall call) {
        run(call, () -> service.search(call.getString("address")));
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        run(call, service::disconnect);
    }

    @PluginMethod
    public void publish(PluginCall call) {
        readValue(call, "window.dcDutySyncContents", contents -> {
            service.publish(new JSONObject(contents));
            return new JSObject();
        });
    }

    private void readValue(PluginCall call, String expression, ValueOperation operation) {
        // Capacitor can log request arguments. Keep the key and schedule out of those arguments.
        bridge.eval(expression, value -> bridge.execute(() -> run(call, () -> {
            Object decoded = value == null ? null : new JSONTokener(value).nextValue();
            if (!(decoded instanceof String)) throw new IllegalArgumentException("Данные операции недоступны.");
            return operation.apply((String) decoded);
        })));
    }

    private void run(PluginCall call, Operation operation) {
        try {
            call.resolve(JSObject.fromJSONObject(operation.run()));
        } catch (Exception error) {
            String message = error.getMessage();
            call.reject(message != null && message.matches("(?s).*[А-Яа-яЁё].*") ?
                message : "Не удалось выполнить операцию синхронизации.");
        }
    }

    @Override
    protected void handleOnDestroy() {
        service.close();
    }

    private interface Operation {
        JSONObject run() throws Exception;
    }

    private interface ValueOperation {
        JSONObject apply(String value) throws Exception;
    }
}
