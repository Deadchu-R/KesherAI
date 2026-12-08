package dev.kesherai.wearinstall.core;

import java.io.IOException;

/** An install or pairing failure with a {@link Problem} code the screen can explain. */
public final class WearInstallException extends IOException {
    public final Problem problem;

    /**
     * @param problem the code
     * @param detail a short technical detail (kept for the log, shown only under "details")
     */
    public WearInstallException(Problem problem, String detail) {
        super(problem + (detail == null || detail.isEmpty() ? "" : ": " + detail));
        this.problem = problem;
    }
}
