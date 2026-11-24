package com.gilnet.gpmconnect;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(android.os.Bundle savedInstanceState) {
        registerPlugin(GilnetBubblesPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
