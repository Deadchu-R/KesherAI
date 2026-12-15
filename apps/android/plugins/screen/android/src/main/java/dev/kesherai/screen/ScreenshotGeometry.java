package dev.kesherai.screen;

/** Fits the native screen into the model image and reverses that transform. */
final class ScreenshotGeometry {
    static final int WIDTH = 720;
    static final int HEIGHT = 1280;

    final int nativeWidth;
    final int nativeHeight;
    final int width;
    final int height;
    final int left;
    final int top;

    ScreenshotGeometry(int nativeWidth, int nativeHeight) {
        if (nativeWidth <= 0 || nativeHeight <= 0) {
            throw new IllegalArgumentException("Native screen dimensions must be positive.");
        }
        this.nativeWidth = nativeWidth;
        this.nativeHeight = nativeHeight;
        double scale = Math.min(1.0, Math.min((double) WIDTH / nativeWidth, (double) HEIGHT / nativeHeight));
        width = Math.max(1, (int) Math.round(nativeWidth * scale));
        height = Math.max(1, (int) Math.round(nativeHeight * scale));
        left = (WIDTH - width) / 2;
        top = (HEIGHT - height) / 2;
    }

    int nativeX(double x) {
        return nativeCoordinate(x, left, width, nativeWidth);
    }

    int nativeY(double y) {
        return nativeCoordinate(y, top, height, nativeHeight);
    }

    private static int nativeCoordinate(double value, int offset, int size, int nativeSize) {
        double position = value - offset;
        if (!Double.isFinite(position) || position < 0 || position >= size) {
            throw new IllegalArgumentException("Predicted point is outside the captured screen.");
        }
        return Math.min(nativeSize - 1, (int) (position * nativeSize / size));
    }
}
