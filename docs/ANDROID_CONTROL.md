# Android control

Connect an Android device authorized for USB debugging. Open **Settings → For developers → Control Android** and select the device. After a successful **Run on Android phone** tool result, the Android control card opens the same panel in chat.

- Tap or drag the device preview. A stationary press runs a long press, and the mouse wheel scrolls. Back, Home, Recents, and Paste are available below the preview.
- Drop files onto the upload area, then choose **Transfer files and install APKs**. APKs are installed with ADB and other files are pushed to Android Downloads. The upload limit is 128 MiB per file.
- Choose **Record MP4** and then **Stop recording** to finalize the file. Android also stops after three minutes. Download the recording before starting another on the same device.

## Text entry

1. **Send text** uses Android key events for printable ASCII that ADB can encode.
2. For Unicode, **Send text** uses scrcpy's clipboard and paste control. Set `KESHER_SCRCPY_SERVER` to the local scrcpy 3.x server file and `KESHER_SCRCPY_VERSION` to that file's matching version before starting KesherAI. Focus an editable field on Android and try **Paste on Android** if the app accepts manual paste only. The text remains on the Android clipboard.
3. **Share text on Android** sends the complete Unicode string to an Android app that accepts shared text. Choose the receiving app on the phone. This path works with system ADB alone.

None of these paths switches the Android keyboard or requires ADB Keyboard.
