// Modified for the NUI2 trial: the word being composed goes into CPUI as ordinary text and is
// replaced as it changes, because CPUI drops a composition (and any key) when focus or Enter comes.
package dev.cpui;

import android.text.Editable;
import android.text.Selection;
import android.view.KeyCharacterMap;
import android.view.KeyEvent;
import android.view.inputmethod.BaseInputConnection;

/**
 * The connection of the input method: the buffer holds the word being composed, and CPUI holds the
 * same letters as typed text. A change in the buffer becomes backspaces and new text at the caret.
 * Text that is no longer composed leaves the buffer. A request to delete before the caret of an
 * empty buffer becomes a backspace.
 */
final class CpuiInputConnection extends BaseInputConnection {
    private static final int COMMIT = 0;
    private static final int BACKSPACE = 2;
    private static final int ENTER = 3;
    /** The text is the name of a CPUI key, such as `left`. */
    private static final int KEY = 4;
    private static final int PASTE = 5;

    private final CpuiInputView view;
    private int batch;
    /** The part of the buffer that CPUI already holds. */
    private String shown = "";

    /** Hands a text input event to CPUI, which registers it when it loads. */
    private static native void textEvent(int editor, int kind, String text);

    CpuiInputConnection(CpuiInputView view) {
        super(view, true);
        this.view = view;
    }

    @Override
    public boolean beginBatchEdit() {
        batch++;
        return true;
    }

    @Override
    public boolean endBatchEdit() {
        if (batch > 0 && --batch == 0) {
            sync();
        }
        return batch > 0;
    }

    @Override
    public boolean setComposingText(CharSequence text, int newCursorPosition) {
        return changed(super.setComposingText(text, newCursorPosition));
    }

    @Override
    public boolean setComposingRegion(int start, int end) {
        return changed(super.setComposingRegion(start, end));
    }

    @Override
    public boolean commitText(CharSequence text, int newCursorPosition) {
        return changed(super.commitText(text, newCursorPosition));
    }

    @Override
    public boolean finishComposingText() {
        return changed(super.finishComposingText());
    }

    @Override
    public boolean setSelection(int start, int end) {
        return changed(super.setSelection(start, end));
    }

    @Override
    public boolean deleteSurroundingText(int beforeLength, int afterLength) {
        int missing = beforeLength - Math.max(Selection.getSelectionStart(getEditable()), 0);
        boolean done = changed(super.deleteSurroundingText(beforeLength, afterLength));
        backspace(missing);
        return done;
    }

    @Override
    public boolean deleteSurroundingTextInCodePoints(int beforeLength, int afterLength) {
        Editable text = getEditable();
        int end = Math.max(Selection.getSelectionStart(text), 0);
        int missing = beforeLength - Character.codePointCount(text, 0, end);
        boolean done = changed(super.deleteSurroundingTextInCodePoints(beforeLength, afterLength));
        backspace(missing);
        return done;
    }

    @Override
    public boolean performContextMenuAction(int id) {
        if (id == android.R.id.paste || id == android.R.id.pasteAsPlainText) {
            finishComposingText();
            send(PASTE, "");
            return true;
        }
        return super.performContextMenuAction(id);
    }

    @Override
    public boolean performEditorAction(int action) {
        // CPUI drops keys while a composition is open, so close it before Enter.
        finishComposingText();
        sync();
        send(ENTER, "");
        return true;
    }

    /**
     * A key the input method sends as a key event: Enter and Backspace as
     * {@link #performEditorAction} and {@link #deleteSurroundingText}; an editing key such as an
     * arrow, and a key with a character such as a digit, first end the composition and then go to
     * CPUI or are committed as text, as when pressed in a text field. A key that is handled is
     * consumed along with its release; the rest go on as before, among them those held with Ctrl
     * or Meta.
     */
    @Override
    public boolean sendKeyEvent(KeyEvent event) {
        int code = event.getKeyCode();
        if (code == KeyEvent.KEYCODE_PASTE) {
            return event.getAction() != KeyEvent.ACTION_DOWN
                    || performContextMenuAction(android.R.id.paste);
        }
        String name = keyName(code);
        int c = event.getUnicodeChar(event.getMetaState());
        boolean command = event.isCtrlPressed() || event.isMetaPressed();
        boolean character = c != 0 && (c & KeyCharacterMap.COMBINING_ACCENT) == 0 && !command;
        boolean enter = code == KeyEvent.KEYCODE_ENTER || code == KeyEvent.KEYCODE_NUMPAD_ENTER;
        if (!enter && code != KeyEvent.KEYCODE_DEL && name == null && !character) {
            return super.sendKeyEvent(event);
        }
        if (event.getAction() != KeyEvent.ACTION_DOWN) {
            return true;
        }
        if (enter) {
            sync();
            send(ENTER, "");
        } else if (code == KeyEvent.KEYCODE_DEL) {
            deleteSurroundingText(1, 0);
        } else if (name != null) {
            finishComposingText();
            send(KEY, name);
        } else {
            finishComposingText();
            commitText(new String(Character.toChars(c)), 1);
        }
        return true;
    }

    /** The name of the CPUI key, or null for a key that does not edit. */
    private static String keyName(int code) {
        switch (code) {
            case KeyEvent.KEYCODE_DPAD_LEFT:
                return "left";
            case KeyEvent.KEYCODE_DPAD_RIGHT:
                return "right";
            case KeyEvent.KEYCODE_DPAD_UP:
                return "up";
            case KeyEvent.KEYCODE_DPAD_DOWN:
                return "down";
            case KeyEvent.KEYCODE_MOVE_HOME:
                return "home";
            case KeyEvent.KEYCODE_MOVE_END:
                return "end";
            case KeyEvent.KEYCODE_PAGE_UP:
                return "pageup";
            case KeyEvent.KEYCODE_PAGE_DOWN:
                return "pagedown";
            case KeyEvent.KEYCODE_FORWARD_DEL:
                return "delete";
            case KeyEvent.KEYCODE_TAB:
                return "tab";
            default:
                return null;
        }
    }

    @Override
    public void closeConnection() {
        super.closeConnection();
        sync();
    }

    /** Syncs the buffer unless in a batch edit, and returns `result` as it is. */
    private boolean changed(boolean result) {
        if (batch == 0) {
            sync();
        }
        return result;
    }

    /** The `count` characters missing before the caret of the buffer become backspaces. */
    private void backspace(int count) {
        for (int i = 0; i < count; i++) {
            send(BACKSPACE, "");
        }
    }

    /**
     * Makes CPUI's text match the buffer, drops what is no longer composed from the buffer, and
     * tells the input method the new state.
     */
    private void sync() {
        if (view.connection != this) {
            return;
        }
        Editable text = getEditable();
        String now = text.toString();
        int same = 0;
        while (same < shown.length() && same < now.length() && shown.charAt(same) == now.charAt(same)) {
            same++;
        }
        if (same > 0 && Character.isHighSurrogate(now.charAt(same - 1))) {
            same--;
        }
        backspace(shown.codePointCount(same, shown.length()));
        if (now.length() > same) {
            send(COMMIT, now.substring(same));
        }
        shown = now;
        int start = getComposingSpanStart(text);
        int end = getComposingSpanEnd(text);
        if (start < 0 || end <= start) {
            text.clear();
            Selection.setSelection(text, 0);
            shown = "";
        } else if (start > 0) {
            text.delete(0, start);
            shown = shown.substring(start);
        }
        view.imm.updateSelection(
                view,
                Selection.getSelectionStart(text),
                Selection.getSelectionEnd(text),
                getComposingSpanStart(text),
                getComposingSpanEnd(text));
    }

    private void send(int kind, String text) {
        if (view.connection == this) {
            textEvent(view.editor, kind, text);
        }
    }
}
