# kesherd media pipeline (spec, r-20261219-72)

Status: spec only. `kesherd` and the Rust workspace do not exist yet (see `docs/research/r-20261219-66.md`, the scaffold task). The code cannot be moved until that scaffold lands, and `native/` is outside what this task may change.

## Scope
Image, audio and video jobs run inside `kesherd`. Node only sends a job description and receives progress events and an output path.

## Design
- Decode and probe audio with Symphonia. Use ffmpeg-next for video and for formats Symphonia lacks. Use the `image` crate (or ffmpeg-next) for images.
- A job is `{id, kind, input_path, output_path, params}`. Inputs and outputs are files or memory-mapped regions. Media bytes never cross the RPC boundary, so there are no Node `Buffer` copies.
- Jobs report progress over the kesherd SSE/WebSocket stream and can be cancelled.
- Each job runs in a worker thread pool with a size limit and a per-job timeout.

## Smoke tests (done when)
1. Decode a short WAV and MP3 and compare the duration with the expected value.
2. Transcode a 1-second MP4 to WebM and check that the output probes correctly.
3. Resize a PNG and check the output dimensions.
4. A test that asserts the Node side only handles paths and JSON.

## Migration order
1. Land the kesherd scaffold and RPC schema.
2. Add the audio job (Symphonia).
3. Add the image job.
4. Add the video job (ffmpeg-next).
5. Switch the TypeScript callers to the kesherd client and delete the Node ffmpeg paths.
