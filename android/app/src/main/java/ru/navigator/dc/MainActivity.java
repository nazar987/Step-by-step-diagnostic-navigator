package ru.navigator.dc;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(DutyBackupPlugin.class);
        registerPlugin(DutySyncPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
