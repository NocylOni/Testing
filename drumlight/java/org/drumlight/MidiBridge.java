package org.drumlight;

import android.content.Context;
import android.media.midi.MidiDevice;
import android.media.midi.MidiDeviceInfo;
import android.media.midi.MidiManager;
import android.media.midi.MidiOutputPort;
import android.media.midi.MidiReceiver;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ConcurrentLinkedQueue;

/**
 * Tiny bridge between Android's MIDI API and Python.
 *
 * Why Java at all? MidiReceiver is an abstract class, and pyjnius can only
 * implement Java *interfaces* from Python, not subclass classes. So this
 * file does the receiving and Python just polls a queue every frame.
 *
 * Events are packed as long[4]: {kind, number, value, timestampNanos}
 * kind: 1 = note on (velocity > 0), 2 = control change.
 * timestampNanos is System.nanoTime() (CLOCK_MONOTONIC), the same clock as
 * Python's time.monotonic(), so hits can be timed precisely even though
 * Python only looks at the queue once per frame.
 */
public class MidiBridge {
    private final MidiManager manager;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ConcurrentLinkedQueue<long[]> queue = new ConcurrentLinkedQueue<>();
    private final List<MidiDevice> openDevices = new ArrayList<>();
    private final List<MidiOutputPort> openPorts = new ArrayList<>();
    private final List<String> names = new ArrayList<>();
    private volatile String status = "No MIDI device";

    public MidiBridge(Context ctx) {
        manager = (MidiManager) ctx.getSystemService(Context.MIDI_SERVICE);
    }

    public boolean isSupported() {
        return manager != null;
    }

    public String getStatus() {
        return status;
    }

    public String[] getDeviceNames() {
        synchronized (names) {
            return names.toArray(new String[0]);
        }
    }

    /** Open every MIDI device that has an output, now and when plugged in later. */
    public void start() {
        if (manager == null) {
            status = "This phone has no MIDI support";
            return;
        }
        manager.registerDeviceCallback(new MidiManager.DeviceCallback() {
            @Override
            public void onDeviceAdded(MidiDeviceInfo info) {
                open(info);
            }

            @Override
            public void onDeviceRemoved(MidiDeviceInfo info) {
                String n = nameOf(info);
                synchronized (names) {
                    names.remove(n);
                }
                status = "Disconnected: " + n;
            }
        }, handler);
        for (MidiDeviceInfo info : manager.getDevices()) {
            open(info);
        }
    }

    private static String nameOf(MidiDeviceInfo info) {
        Bundle p = info.getProperties();
        String n = p.getString(MidiDeviceInfo.PROPERTY_NAME);
        if (n == null) n = p.getString(MidiDeviceInfo.PROPERTY_PRODUCT);
        return n == null ? "MIDI device " + info.getId() : n;
    }

    private void open(final MidiDeviceInfo info) {
        if (info.getOutputPortCount() == 0) return;   // nothing to listen to
        manager.openDevice(info, new MidiManager.OnDeviceOpenedListener() {
            @Override
            public void onDeviceOpened(MidiDevice device) {
                if (device == null) {
                    status = "Could not open " + nameOf(info);
                    return;
                }
                openDevices.add(device);
                for (int i = 0; i < info.getOutputPortCount(); i++) {
                    MidiOutputPort port = device.openOutputPort(i);
                    if (port != null) {
                        port.connect(new Parser());
                        openPorts.add(port);
                    }
                }
                synchronized (names) {
                    names.add(nameOf(info));
                }
                status = "Connected: " + nameOf(info);
            }
        }, handler);
    }

    /** Drain queued events as a flat array of 4 longs per event. */
    public long[] poll() {
        ArrayList<long[]> got = new ArrayList<>();
        long[] e;
        while ((e = queue.poll()) != null) got.add(e);
        long[] out = new long[got.size() * 4];
        for (int i = 0; i < got.size(); i++) {
            System.arraycopy(got.get(i), 0, out, i * 4, 4);
        }
        return out;
    }

    public void close() {
        for (MidiOutputPort p : openPorts) {
            try { p.close(); } catch (IOException ignored) { }
        }
        for (MidiDevice d : openDevices) {
            try { d.close(); } catch (IOException ignored) { }
        }
        openPorts.clear();
        openDevices.clear();
    }

    /** Byte-level MIDI parser with running status. */
    private class Parser extends MidiReceiver {
        private int running = 0;
        private int need = 0;
        private final int[] data = new int[2];
        private int have = 0;

        @Override
        public void onSend(byte[] msg, int offset, int count, long timestamp) {
            long ts = timestamp > 0 ? timestamp : System.nanoTime();
            for (int i = offset; i < offset + count; i++) {
                int b = msg[i] & 0xFF;
                if (b >= 0xF8) continue;               // real-time: clock, active sensing
                if (b >= 0x80) {
                    if (b >= 0xF0) { running = 0; need = 0; continue; }  // sysex etc.
                    running = b;
                    int type = b & 0xF0;
                    need = (type == 0xC0 || type == 0xD0) ? 1 : 2;
                    have = 0;
                    continue;
                }
                if (running == 0) continue;
                data[have++] = b;
                if (have < need) continue;
                have = 0;                               // running status: reuse
                int type = running & 0xF0;
                if (type == 0x90 && data[1] > 0) {
                    queue.add(new long[]{1, data[0], data[1], ts});
                } else if (type == 0xB0) {
                    queue.add(new long[]{2, data[0], data[1], ts});
                }
            }
        }
    }
}
