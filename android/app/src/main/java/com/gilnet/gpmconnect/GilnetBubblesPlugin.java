package com.gilnet.gpmconnect;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.JSObject;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "GilnetBubbles")
public class GilnetBubblesPlugin extends Plugin {
    @PluginMethod
    public void requestPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(getContext())) {
            call.resolve();
            return;
        }

        Intent intent = new Intent(
            Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
            Uri.parse("package:" + getContext().getPackageName())
        );
        getActivity().startActivity(intent);
        call.resolve();
    }

    @PluginMethod
    public void sync(PluginCall call) {
        boolean signedIn = call.getBoolean("signedIn", false);
        boolean rooms = signedIn && call.getBoolean("roomBubble", true);
        boolean restaurant = signedIn && call.getBoolean("restaurantBubble", true);
        boolean attendance = signedIn && call.getBoolean("attendanceBubble", true);
        boolean bookings = signedIn && call.getBoolean("bookingBubble", true);
        boolean overlayAllowed =
            Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(getContext());

        Intent service = new Intent(getContext(), GilnetBubblesService.class);
        if (!overlayAllowed || !(rooms || restaurant || attendance || bookings)) {
            getContext().stopService(service);
        } else {
            service.putExtra("signedIn", true);
            service.putExtra("rooms", rooms);
            service.putExtra("restaurant", restaurant);
            service.putExtra("attendance", attendance);
            service.putExtra("bookings", bookings);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                getContext().startForegroundService(service);
            } else {
                getContext().startService(service);
            }
        }

        JSObject result = new JSObject();
        result.put("overlayAllowed", overlayAllowed);
        call.resolve(result);
    }
}
