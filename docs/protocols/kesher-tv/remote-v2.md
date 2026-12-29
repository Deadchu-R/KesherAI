# Remote v2: Protobuf subset

Transport: TLS 1.2+, TCP 6466, mutual certificates. Each message is a varint length followed by a `RemoteMessage`.
Pairing (port 6467) is out of scope; Kesher TV pairs through [pairing-qr.md](pairing-qr.md).
Field numbers follow the public reverse-engineered Remote v2 descriptions. Only this subset is implemented; the rest is skipped.

```proto
syntax = "proto2";
package kesher.tv.remote.v2;

message RemoteMessage {
  optional RemoteConfigure remote_configure = 1;
  optional RemoteSetActive remote_set_active = 2;
  optional RemoteError remote_error = 3;
  optional RemotePingRequest remote_ping_request = 8;
  optional RemotePingResponse remote_ping_response = 9;
  optional RemoteKeyInject remote_key_inject = 10;
  optional RemoteImeKeyInject remote_ime_key_inject = 20;
  optional RemoteStart remote_start = 40;
}

message RemoteConfigure { required int32 code1 = 1; optional RemoteDeviceInfo device_info = 2; }
message RemoteDeviceInfo {
  optional string model = 1;
  optional string vendor = 2;
  optional string package_name = 5;
  optional string app_version = 6;
}
message RemoteSetActive { required int32 active = 1; }
message RemoteError { required bool value = 1; optional RemoteMessage message = 2; }
message RemotePingRequest { required int32 val1 = 1; optional int32 val2 = 2; }
message RemotePingResponse { required int32 val1 = 1; }

enum RemoteDirection { UNKNOWN_DIRECTION = 0; START_LONG = 1; END_LONG = 2; SHORT = 3; }
message RemoteKeyInject { required int32 key_code = 1; required RemoteDirection direction = 2; }

message RemoteImeKeyInject {
  optional RemoteAppInfo app_info = 1;
  optional RemoteTextFieldStatus text_field_status = 2;
}
message RemoteAppInfo { optional int32 counter = 1; optional string label = 4; optional string app_package = 12; }
message RemoteTextFieldStatus {
  optional int32 counter_field = 1;
  optional string value = 2;
  optional int32 start = 3;
  optional int32 end = 4;
  optional string label = 6;
}

message RemoteStart { required bool started = 1; }
```

## Handshake
1. Server sends `remote_configure`. Client answers `remote_configure` with `code1 = 622` and `device_info` (`vendor = "Kesher"`, `package_name = "ai.kesher.tv"`).
2. Server sends `remote_set_active`; client answers `active = 622`.
3. Server sends `remote_start { started: true }`. Keys may be sent from here on.

## Rules
- Answer every `remote_ping_request` with a `remote_ping_response` of the same `val1` within 5 s, or the TV drops the link.
- A tap is one `RemoteKeyInject` with `direction = SHORT`. A hold is `START_LONG` then `END_LONG`.
- `key_code` is an Android `KeyEvent` code: DPAD_UP 19, DPAD_DOWN 20, DPAD_LEFT 21, DPAD_RIGHT 22, DPAD_CENTER 23, BACK 4, HOME 3, VOLUME_UP 24, VOLUME_DOWN 25, MUTE 164, POWER 26, MEDIA_PLAY_PAUSE 85.
- Reconnect with backoff 1, 2, 4, 8, 15 s (cap) while the app is in the foreground.
