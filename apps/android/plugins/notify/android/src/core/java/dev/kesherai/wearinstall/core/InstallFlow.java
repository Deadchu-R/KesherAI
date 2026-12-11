package dev.kesherai.wearinstall.core;

/**
 * The "Install on watch" guide as a state machine: one step per screen, in order, with what each step needs before
 * "Next", and where an error sends the user. The phone plugin owns one instance (so a reload of the page keeps the
 * place), feeds it what it detects, and shows its state; it has no Android code and no clock, so it is unit tested.
 */
public final class InstallFlow {
    /** The steps, in order. */
    public enum Step {
        /** A Wear OS watch is paired with this phone (found over the Wear Data Layer). */
        WATCH,
        /** Developer options on the watch (tap "Build number" seven times). */
        DEVELOPER,
        /** Watch and phone on the same Wi-Fi. */
        NETWORK,
        /** "ADB debugging" and "Wireless debugging" on in the watch's Developer options. */
        WIRELESS,
        /** "Pair new device": the six-digit code and address typed into the phone. */
        PAIR,
        /** Connect and send the watch app. */
        INSTALL,
        /** Done: open the app, then turn debugging off again. */
        FINISH
    }

    /** Where the current step is. */
    public enum Status { IDLE, WORKING, DONE, ERROR }

    private Step step = Step.WATCH;
    private Status status = Status.IDLE;
    private Problem problem;
    private String detail = "";
    private int percent;
    private boolean askOnWatch;
    private boolean verifying;
    private String verifiedVersion = "";
    private int revision;

    private String watchName;
    private boolean watchChecked;
    private boolean phoneOnWifi;
    private boolean paired;
    private boolean installed;
    private String pairHost = "";
    private int pairPort;
    private String connectHost = "";
    private int connectPort;

    /** The current step. */
    public Step step() { return step; }
    /** The current step's status. */
    public Status status() { return status; }
    /** The last problem, or null. */
    public Problem problem() { return problem; }
    /** A short technical detail for the last problem ("details" on the screen). */
    public String detail() { return detail; }
    /** Install progress, 0 to 100. */
    public int percent() { return percent; }
    /** True while the watch shows "Allow debugging?" and waits for a tap. */
    public boolean askOnWatch() { return askOnWatch; }
    /** True after the APK was sent, while the phone asks the watch which version it now has. */
    public boolean verifying() { return verifying; }
    /** The version the watch reported after the last install ("0.6.610 (412)"), or "" when not read. */
    public String verifiedVersion() { return verifiedVersion; }
    /** Grows with every change, so the screen can skip repaints. */
    public int revision() { return revision; }
    /** The paired watch's name, or null when none was found. */
    public String watchName() { return watchName; }
    /** True once the phone has looked for a watch. */
    public boolean watchChecked() { return watchChecked; }
    public boolean phoneOnWifi() { return phoneOnWifi; }
    public boolean paired() { return paired; }
    public boolean installed() { return installed; }
    public String pairHost() { return pairHost; }
    public int pairPort() { return pairPort; }
    public String connectHost() { return connectHost; }
    public int connectPort() { return connectPort; }

    /** True when "Next" is allowed now. Manual steps (developer options, wireless debugging) only need a tap. */
    public boolean canNext() {
        if (status == Status.WORKING) return false;
        switch (step) {
            case NETWORK: return phoneOnWifi;
            case PAIR: return paired;
            case INSTALL: return installed;
            case FINISH: return false;
            default: return true; // WATCH may go on without a found watch: the Data Layer can be slow to answer
        }
    }

    /** True when "Back" is allowed (not on the first step, not while working). */
    public boolean canBack() {
        return status != Status.WORKING && step != Step.WATCH;
    }

    /** Next step, when allowed; returns whether it moved. */
    public boolean next() {
        if (!canNext()) return false;
        go(Step.values()[step.ordinal() + 1]);
        return true;
    }

    /** Previous step, when allowed; returns whether it moved. */
    public boolean back() {
        if (!canBack()) return false;
        go(Step.values()[step.ordinal() - 1]);
        return true;
    }

    /** Clears an error so the step can be tried again. */
    public void retry() {
        if (status != Status.ERROR) return;
        status = Status.IDLE;
        problem = null;
        detail = "";
        changed();
    }

    /** Back to the first step, keeping what was detected (to install an update later from the same screen). */
    public void restart() {
        installed = false;
        go(Step.WATCH);
    }

    /** "I already paired this phone with the watch": go straight to installing. */
    public void skipPairing() {
        if (step != Step.PAIR || status == Status.WORKING) return;
        paired = true;
        go(Step.INSTALL);
    }

    /** The Data Layer answered: {@code name} is the paired watch, or null when there is none. */
    public void watch(String name) {
        watchName = name == null || name.isEmpty() ? null : name;
        watchChecked = true;
        if (step == Step.WATCH && status != Status.WORKING) status = watchName != null ? Status.DONE : Status.IDLE;
        changed();
    }

    /** Whether the phone is on Wi-Fi now. */
    public void network(boolean onWifi) {
        phoneOnWifi = onWifi;
        if (step == Step.NETWORK) {
            status = onWifi ? Status.DONE : Status.IDLE;
            if (!onWifi) problem = Problem.NOT_ON_WIFI;
            else if (problem == Problem.NOT_ON_WIFI) problem = null;
        }
        changed();
    }

    /**
     * The phone found a watch service on the network (mDNS), or the user typed it.
     *
     * @param pairing true for the pairing port ("Pair new device"), false for the connect port
     */
    public void address(boolean pairing, String host, int port) {
        if (host == null || host.isEmpty() || port <= 0 || port > 65535) return;
        if (pairing) { pairHost = host; pairPort = port; }
        else { connectHost = host; connectPort = port; }
        if (!pairing && step == Step.WIRELESS && status != Status.WORKING) status = Status.DONE;
        changed();
    }

    /** Pairing or installing has started on the current step. */
    public void working() {
        status = Status.WORKING;
        problem = null;
        detail = "";
        percent = 0;
        askOnWatch = false;
        verifying = false;
        verifiedVersion = "";
        changed();
    }

    /** The pairing worked. */
    public void pairedOk() {
        paired = true;
        if (step == Step.PAIR) status = Status.DONE;
        changed();
    }

    /** The watch asks "Allow debugging?" (older Wi-Fi debugging): the screen tells the user to tap Allow. */
    public void askingOnWatch() {
        askOnWatch = true;
        changed();
    }

    /** Bytes sent of the APK. */
    public void progress(long sent, long total) {
        int p = total <= 0 ? 0 : (int) Math.min(100, sent * 100 / total);
        if (p == percent) return;
        percent = p;
        changed();
    }

    /** All bytes are on the watch and the installer said "Success": now reading back the installed version. */
    public void verifyingVersion() {
        verifying = true;
        askOnWatch = false;
        percent = 100;
        changed();
    }

    /** The install worked. */
    public void installedOk() {
        installedOk("");
    }

    /**
     * The install worked and the watch confirmed it.
     *
     * @param version what the watch reports now ("0.6.610 (412)"); "" when it could not be read
     */
    public void installedOk(String version) {
        verifiedVersion = version == null ? "" : version;
        verifying = false;
        installed = true;
        askOnWatch = false;
        percent = 100;
        if (step == Step.INSTALL) status = Status.DONE;
        changed();
    }

    /**
     * Something failed on the current step. A watch that does not trust the phone yet sends the user back to pairing.
     *
     * @param p the problem
     * @param why a short technical detail
     */
    public void failed(Problem p, String why) {
        askOnWatch = false;
        verifying = false;
        if (p == Problem.NOT_PAIRED && step == Step.INSTALL) {
            paired = false;
            step = Step.PAIR;
        }
        status = Status.ERROR;
        problem = p;
        detail = why == null ? "" : why;
        changed();
    }

    private void go(Step s) {
        step = s;
        problem = null;
        detail = "";
        askOnWatch = false;
        // A step whose condition is already met shows as done when the user arrives.
        status = (s == Step.WATCH && watchName != null) || (s == Step.NETWORK && phoneOnWifi)
                || (s == Step.WIRELESS && connectPort > 0) || (s == Step.PAIR && paired)
                || (s == Step.INSTALL && installed) ? Status.DONE : Status.IDLE;
        if (s == Step.INSTALL && !installed) percent = 0;
        changed();
    }

    private void changed() {
        revision++;
    }
}
