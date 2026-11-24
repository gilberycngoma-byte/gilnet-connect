package com.gilnet.gpmconnect;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.provider.Settings;
import android.view.Gravity;
import android.view.WindowManager;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.core.app.NotificationCompat;

public class GilnetBubblesService extends Service {
    private static final String CHANNEL_ID = "gilnet_floating_bubbles";
    private static final int NOTIFICATION_ID = 24819;
    private static final long DIM_DELAY_MS = 10 * 60 * 1000L;

    private final Handler handler = new Handler();
    private final Runnable dimRunnable = this::dimBubbles;
    private WindowManager windowManager;
    private LinearLayout bubblePanel;
    private boolean rooms = true;
    private boolean restaurant = true;
    private boolean attendance = true;
    private boolean bookings = true;

    @Override
    public void onCreate() {
        super.onCreate();
        windowManager = (WindowManager) getSystemService(WINDOW_SERVICE);
        createNotificationChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null) {
            boolean signedIn = intent.getBooleanExtra("signedIn", false);
            rooms = signedIn && intent.getBooleanExtra("rooms", false);
            restaurant = signedIn && intent.getBooleanExtra("restaurant", false);
            attendance = signedIn && intent.getBooleanExtra("attendance", false);
            bookings = signedIn && intent.getBooleanExtra("bookings", false);
            getSharedPreferences(CHANNEL_ID, MODE_PRIVATE)
                .edit()
                .putBoolean("rooms", rooms)
                .putBoolean("restaurant", restaurant)
                .putBoolean("attendance", attendance)
                .putBoolean("bookings", bookings)
                .apply();
        } else {
            android.content.SharedPreferences preferences =
                getSharedPreferences(CHANNEL_ID, MODE_PRIVATE);
            rooms = preferences.getBoolean("rooms", false);
            restaurant = preferences.getBoolean("restaurant", false);
            attendance = preferences.getBoolean("attendance", false);
            bookings = preferences.getBoolean("bookings", false);
        }

        if (!hasBubbles() || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
            && !Settings.canDrawOverlays(this))) {
            stopSelf();
            return START_NOT_STICKY;
        }

        startForeground(NOTIFICATION_ID, buildNotification());
        showBubbles();
        resetDimTimer();
        return START_STICKY;
    }

    private boolean hasBubbles() {
        return rooms || restaurant || attendance || bookings;
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID,
            "Floating shortcuts",
            NotificationManager.IMPORTANCE_LOW
        );
        channel.setDescription("Keeps GILNET quick-access bubbles available outside the app.");
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager != null) manager.createNotificationChannel(channel);
    }

    private Notification buildNotification() {
        Intent launchIntent = new Intent(this, MainActivity.class);
        launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pendingIntent = PendingIntent.getActivity(
            this,
            0,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("GILNET quick access is active")
            .setContentText("Floating shortcuts are available on screen.")
            .setContentIntent(pendingIntent)
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build();
    }

    private void showBubbles() {
        removeBubbles();
        bubblePanel = new LinearLayout(this);
        bubblePanel.setOrientation(LinearLayout.VERTICAL);
        bubblePanel.setGravity(Gravity.CENTER_HORIZONTAL);
        bubblePanel.setPadding(dp(6), dp(8), dp(6), dp(8));
        bubblePanel.setBackground(roundBackground(0xCC172554, dp(22)));
        addBubble("Rm", "Rooms", "/dashboard", rooms);
        addBubble("Rs", "Restaurant", "/restaurant", restaurant);
        addBubble("At", "Staff Attendance", "/attendance", attendance);
        addBubble("Bk", "Bookings", "/reservations", bookings);

        int windowType = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
            : WindowManager.LayoutParams.TYPE_PHONE;
        WindowManager.LayoutParams layoutParams = new WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            windowType,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        );
        layoutParams.gravity = Gravity.RIGHT | Gravity.CENTER_VERTICAL;
        try {
            windowManager.addView(bubblePanel, layoutParams);
        } catch (WindowManager.BadTokenException | SecurityException error) {
            android.util.Log.e("GilnetBubbles", "Could not display floating shortcut overlay.", error);
            stopSelf();
        }
    }

    private void addBubble(String shortLabel, String label, String route, boolean enabled) {
        if (!enabled) return;
        TextView bubble = new TextView(this);
        bubble.setText(shortLabel);
        bubble.setTextColor(0xFFFFFFFF);
        bubble.setTextSize(13);
        bubble.setGravity(Gravity.CENTER);
        bubble.setContentDescription(label);
        bubble.setBackground(roundBackground(0xFF2563EB, dp(28)));
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(dp(48), dp(48));
        params.bottomMargin = dp(7);
        bubblePanel.addView(bubble, params);
        bubble.setOnClickListener(view -> openRoute(route));
        bubble.setOnTouchListener((view, event) -> {
            if (event.getAction() == android.view.MotionEvent.ACTION_DOWN) resetDimTimer();
            return false;
        });
    }

    private GradientDrawable roundBackground(int color, int radius) {
        GradientDrawable background = new GradientDrawable();
        background.setColor(color);
        background.setCornerRadius(radius);
        background.setStroke(dp(1), 0x66FFFFFF);
        return background;
    }

    private void openRoute(String route) {
        Intent intent = new Intent(this, MainActivity.class);
        intent.setAction(Intent.ACTION_VIEW);
        intent.setData(android.net.Uri.parse("gilnet://bubble" + route));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        startActivity(intent);
        resetDimTimer();
    }

    private void resetDimTimer() {
        handler.removeCallbacks(dimRunnable);
        if (bubblePanel != null) bubblePanel.setAlpha(1f);
        handler.postDelayed(dimRunnable, DIM_DELAY_MS);
    }

    private void dimBubbles() {
        if (bubblePanel != null) bubblePanel.setAlpha(0.3f);
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void removeBubbles() {
        handler.removeCallbacks(dimRunnable);
        if (bubblePanel != null && windowManager != null) {
            try {
                windowManager.removeView(bubblePanel);
            } catch (IllegalArgumentException error) {
                android.util.Log.w("GilnetBubbles", "Overlay view was already removed.", error);
            }
            bubblePanel = null;
        }
    }

    @Override
    public void onDestroy() {
        removeBubbles();
        stopForeground(true);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
