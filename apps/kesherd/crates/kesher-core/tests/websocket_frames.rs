use kesher_core::websocket::{
    close_frame, event_json, parse_call, pong_frame, text_frame, Decoder, Incoming, CLOSE_NOT_UTF8, CLOSE_PROTOCOL,
    CLOSE_TOO_BIG, MAX_MESSAGE,
};

fn client_frame(first: u8, payload: &[u8]) -> Vec<u8> {
    let mask = [0x12, 0x34, 0x56, 0x78];
    let mut bytes = vec![first];
    if payload.len() <= 125 {
        bytes.push(0x80 | payload.len() as u8);
    } else {
        bytes.push(0xfe);
        bytes.extend_from_slice(&u16::try_from(payload.len()).unwrap().to_be_bytes());
    }
    bytes.extend_from_slice(&mask);
    bytes.extend(payload.iter().zip(mask.into_iter().cycle()).map(|(byte, key)| byte ^ key));
    bytes
}

#[test]
fn reads_an_extended_text_frame_one_byte_at_a_time() {
    let message = "é".repeat(63);
    let frame = client_frame(0x81, message.as_bytes());
    let mut decoder = Decoder::default();

    for byte in &frame[..frame.len() - 1] {
        decoder.push(std::slice::from_ref(byte));
        assert_eq!(decoder.next_message(), Ok(None));
    }
    decoder.push(&frame[frame.len() - 1..]);
    assert_eq!(decoder.next_message(), Ok(Some(Incoming::Text(message))));
    assert_eq!(decoder.next_message(), Ok(None));
}

#[test]
fn yields_a_ping_before_finishing_a_fragmented_text_message() {
    let mut decoder = Decoder::default();
    decoder.push(&client_frame(0x01, &[0xc3]));
    assert_eq!(decoder.next_message(), Ok(None));

    decoder.push(&client_frame(0x89, &[0, 0xff]));
    assert_eq!(decoder.next_message(), Ok(Some(Incoming::Ping(vec![0, 0xff]))));
    assert_eq!(decoder.next_message(), Ok(None));

    decoder.push(&client_frame(0x80, &[0xa9]));
    assert_eq!(decoder.next_message(), Ok(Some(Incoming::Text("é".into()))));
    assert_eq!(decoder.next_message(), Ok(None));
}

#[test]
fn drains_multiple_frames_from_one_push_in_order() {
    let frames = [client_frame(0x81, b"first"), client_frame(0x81, b""), client_frame(0x88, &[0x03, 0xe8])];
    let mut decoder = Decoder::default();
    decoder.push(&frames.concat());

    assert_eq!(decoder.next_message(), Ok(Some(Incoming::Text("first".into()))));
    assert_eq!(decoder.next_message(), Ok(Some(Incoming::Text(String::new()))));
    assert_eq!(decoder.next_message(), Ok(Some(Incoming::Close(Some(1000)))));
    assert_eq!(decoder.next_message(), Ok(None));
}

#[test]
fn rejects_unmasked_client_frames() {
    let mut decoder = Decoder::default();
    decoder.push(&text_frame("hello"));
    assert_eq!(decoder.next_message(), Err(CLOSE_PROTOCOL));
}

#[test]
fn enforces_the_control_frame_length_limit() {
    let mut decoder = Decoder::default();
    decoder.push(&client_frame(0x89, &[0; 125]));
    assert_eq!(decoder.next_message(), Ok(Some(Incoming::Ping(vec![0; 125]))));

    for opcode in [0x88, 0x89, 0x8a] {
        let mut decoder = Decoder::default();
        decoder.push(&client_frame(opcode, &[0; 126]));
        assert_eq!(decoder.next_message(), Err(CLOSE_PROTOCOL), "opcode {opcode:#x}");
    }
}

#[test]
fn rejects_oversized_lengths_as_soon_as_the_header_is_complete() {
    let mut medium = vec![0x81, 0xfe];
    medium.extend_from_slice(&u16::try_from(MAX_MESSAGE + 1).unwrap().to_be_bytes());
    let mut large = vec![0x81, 0xff];
    large.extend_from_slice(&u64::from(u32::MAX).to_be_bytes());

    for header in [medium, large] {
        let mut decoder = Decoder::default();
        decoder.push(&header[..header.len() - 1]);
        assert_eq!(decoder.next_message(), Ok(None));
        decoder.push(&header[header.len() - 1..]);
        assert_eq!(decoder.next_message(), Err(CLOSE_TOO_BIG));
    }
}

#[test]
fn enforces_the_message_limit_across_fragments() {
    let mut decoder = Decoder::default();
    decoder.push(&client_frame(0x01, &[b'a'; MAX_MESSAGE]));
    assert_eq!(decoder.next_message(), Ok(None));
    decoder.push(&client_frame(0x80, b"b"));
    assert_eq!(decoder.next_message(), Err(CLOSE_TOO_BIG));
}

#[test]
fn rejects_invalid_utf8_when_a_text_message_is_complete() {
    let mut decoder = Decoder::default();
    decoder.push(&client_frame(0x01, &[0xc3]));
    assert_eq!(decoder.next_message(), Ok(None));
    decoder.push(&client_frame(0x80, b"a"));
    assert_eq!(decoder.next_message(), Err(CLOSE_NOT_UTF8));
}

#[test]
fn decoder_does_not_panic_on_seeded_random_bytes() {
    let mut seed = 0x4b65_7368u32;
    let mut next_byte = || {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        seed.to_le_bytes()[0]
    };

    for _ in 0..2048 {
        let bytes: Vec<_> = (0..usize::from(next_byte())).map(|_| next_byte()).collect();
        let mut decoder = Decoder::default();
        'chunks: for chunk in bytes.chunks(1 + usize::from(next_byte() % 16)) {
            decoder.push(chunk);
            loop {
                match decoder.next_message() {
                    Ok(Some(Incoming::Text(_) | Incoming::Ping(_))) => {}
                    Ok(None) => break,
                    Ok(Some(Incoming::Close(_))) | Err(_) => break 'chunks,
                }
            }
        }
    }
}

#[test]
fn encodes_unmasked_server_frames() {
    assert_eq!(text_frame("é"), [0x81, 2, 0xc3, 0xa9]);
    for (len, header) in [
        (125, &[0x81, 125][..]),
        (126, &[0x81, 126, 0, 126][..]),
        (65_535, &[0x81, 126, 0xff, 0xff][..]),
        (65_536, &[0x81, 127, 0, 0, 0, 0, 0, 1, 0, 0][..]),
    ] {
        let message = "a".repeat(len);
        assert_eq!(text_frame(&message), [header, message.as_bytes()].concat());
    }
    assert_eq!(pong_frame(&[0, 0xff]), [0x8a, 2, 0, 0xff]);
    assert_eq!(close_frame(None), [0x88, 0]);
    assert_eq!(close_frame(Some(1000)), [0x88, 2, 0x03, 0xe8]);
}

#[test]
fn parses_the_call_envelope() {
    let call = parse_call(" \n{\"id\":9007199254740991, \"call\":\"status\"}\t").expect("valid call");
    assert_eq!(call.id, 9_007_199_254_740_991);
    assert_eq!(call.name, "status");
    assert_eq!(call.run, None);
    assert_eq!(parse_call(r#"{"run":3,"call":"watch","id":2}"#).and_then(|c| c.run), Some(3));

    for invalid in [
        r#"{"call":"status","id":9007199254740992}"#,
        r#"{"call":"status","id":1,"id":2}"#,
        r#"{"call":"sta\u0074us","id":1}"#,
        r#"{"call":"status","id":1}{}"#,
        r#"{"call":"watch","id":1,"run":"3"}"#,
        r#"{"call":"watch","id":1,"run":3,"run":3}"#,
        r#"{"call":"watch","id":1,"path":3}"#,
    ] {
        assert!(parse_call(invalid).is_none(), "accepted {invalid}");
    }
}

#[test]
fn embeds_event_data_as_json() {
    assert_eq!(event_json("status", r#"{"items":[1,true]}"#), r#"{"event":"status","data":{"items":[1,true]}}"#);
    assert_eq!(event_json("heartbeat", "null"), r#"{"event":"heartbeat","data":null}"#);
}
