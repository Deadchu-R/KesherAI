//! The Windows backend: DXGI Desktop Duplication of one monitor, a D3D11 video processor that turns the BGRA desktop
//! picture into NV12 on the GPU, and the graphics card's own Media Foundation H.264 encoder (a hardware MFT: NVENC,
//! AMF or Quick Sync behind Microsoft's interface). The picture never comes back to the CPU; only the encoded bytes do.
//!
//! When anything here fails the JS side gives that picture to the JPEG path, and after three failures in a row it
//! drops native until restart (packages/core/src/native-live.ts). No hardware encoder: `probe` says so and the app
//! never turns native on (apps/desktop/src/native-capture.ts).
//!
//! Lifetime: nothing is created when the addon loads. `start` (first picture of a live remote session) makes the
//! device, the duplication and the encoder; `stop` (session closed or monitor switched) releases all of them and
//! Media Foundation. Plan and what is measured on the PC: docs/REMOTE_CAPTURE.md.

use kesher_remote_capture::backend::{Backend, BackendError, Frame, Output};
use kesher_remote_capture::plan::{self, Turn};
use kesher_remote_capture::annexb;
use std::mem::ManuallyDrop;
use std::time::{Duration, Instant};
use windows::core::{Interface, GUID, PWSTR};
use windows::Win32::Foundation::{HMODULE, RECT};
use windows::Win32::Graphics::Direct3D::{D3D_DRIVER_TYPE_UNKNOWN, D3D_FEATURE_LEVEL_11_0, D3D_FEATURE_LEVEL_11_1};
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_FORMAT_NV12, DXGI_RATIONAL, DXGI_SAMPLE_DESC};
use windows::Win32::Graphics::Dxgi::*;
use windows::Win32::Media::MediaFoundation::*;
use windows::Win32::System::Com::{CoInitializeEx, CoTaskMemFree, COINIT_MULTITHREADED};
use windows::Win32::System::Variant::VARIANT;

/// The nominal frame rate told to the encoder (the real rate follows the screen; timestamps are real).
const FPS: u32 = 30;
/// A periodic IDR as a safety net (10 s); the phone asks for one itself when it joins or falls behind.
const GOP: u32 = FPS * 10;
/// How long one call waits for the encoder after it took a picture.
const ENCODE_WAIT: Duration = Duration::from_millis(40);
/// An encoder that keeps a picture longer than this is stuck: the call fails, so the JS side counts it and, after
/// three, goes back to JPEG instead of showing a frozen screen.
const STALL: Duration = Duration::from_millis(500);
/// How long the monitor list is reused (the JS side asks for it before every picture).
const OUTPUTS_TTL: Duration = Duration::from_secs(2);

/// Maps a Windows error to the backend's (the text goes to main.log, cut to 120 characters by the binding).
fn failed(what: &str, e: windows::core::Error) -> BackendError {
    BackendError::Failed(format!("{what}: 0x{:08x}", e.code().0 as u32))
}

/// One monitor with the DXGI objects that capture it.
struct Found {
    output: Output,
    adapter: IDXGIAdapter1,
    dxgi_output: IDXGIOutput,
}

/// Every monitor attached to the desktop, on every graphics card, in DXGI's order.
fn enumerate() -> windows::core::Result<Vec<Found>> {
    let mut list = Vec::new();
    unsafe {
        let factory: IDXGIFactory1 = CreateDXGIFactory1()?;
        let mut a = 0;
        while let Ok(adapter) = factory.EnumAdapters1(a) {
            let mut o = 0;
            while let Ok(dxgi_output) = adapter.EnumOutputs(o) {
                let d = dxgi_output.GetDesc()?;
                if d.AttachedToDesktop.as_bool() {
                    let RECT { left, top, right, bottom } = d.DesktopCoordinates;
                    let output = Output {
                        id: plan::output_id(a, o),
                        x: left,
                        y: top,
                        width: (right - left).max(0) as u32,
                        height: (bottom - top).max(0) as u32,
                        primary: left == 0 && top == 0,
                    };
                    list.push(Found { output, adapter: adapter.clone(), dxgi_output });
                }
                o += 1;
            }
            a += 1;
        }
    }
    Ok(list)
}

/// Media Foundation for as long as a session runs (paired MFStartup / MFShutdown).
struct MediaFoundation;

impl MediaFoundation {
    fn start() -> Result<Self, BackendError> {
        unsafe {
            // Media Foundation's objects are free-threaded; an already initialised thread (any model) is fine.
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            MFStartup(MF_VERSION, MFSTARTUP_LITE).map_err(|e| failed("MFStartup", e))?;
        }
        Ok(MediaFoundation)
    }
}

impl Drop for MediaFoundation {
    fn drop(&mut self) {
        unsafe {
            let _ = MFShutdown();
        }
    }
}

/// The hardware H.264 encoders (activation objects), best first, for one graphics card when `luid` is given.
fn hardware_encoders(luid: Option<[u8; 8]>) -> Vec<IMFActivate> {
    let out_type = MFT_REGISTER_TYPE_INFO { guidMajorType: MFMediaType_Video, guidSubtype: MFVideoFormat_H264 };
    let flags = MFT_ENUM_FLAG(MFT_ENUM_FLAG_HARDWARE.0 | MFT_ENUM_FLAG_SORTANDFILTER.0);
    let mut ptr: *mut Option<IMFActivate> = std::ptr::null_mut();
    let mut count = 0u32;
    unsafe {
        let mut ok = false;
        if let Some(luid) = luid {
            let mut attrs: Option<IMFAttributes> = None;
            if MFCreateAttributes(&mut attrs, 1).is_ok() {
                if let Some(attrs) = attrs {
                    ok = attrs.SetBlob(&MFT_ENUM_ADAPTER_LUID, &luid).is_ok()
                        && MFTEnum2(MFT_CATEGORY_VIDEO_ENCODER, flags, None, Some(&out_type), &attrs, &mut ptr, &mut count).is_ok();
                }
            }
        }
        // Older Windows 10 (no MFTEnum2) or no card filter: every hardware encoder.
        if !ok && MFTEnumEx(MFT_CATEGORY_VIDEO_ENCODER, flags, None, Some(&out_type), &mut ptr, &mut count).is_err() {
            return Vec::new();
        }
        if ptr.is_null() {
            return Vec::new();
        }
        // The array is ours: take each reference, then free the array itself.
        let list = (0..count as usize).filter_map(|i| std::ptr::read(ptr.add(i))).collect();
        CoTaskMemFree(Some(ptr as *const _));
        list
    }
}

/// The encoder's name as the driver registered it (for main.log), kept to plain characters.
fn friendly_name(a: &IMFActivate) -> String {
    let mut p = PWSTR::null();
    let mut len = 0u32;
    unsafe {
        if a.GetAllocatedString(&MFT_FRIENDLY_NAME_Attribute, &mut p, &mut len).is_err() || p.is_null() {
            return "MediaFoundation".into();
        }
        let name = p.to_string().unwrap_or_default();
        CoTaskMemFree(Some(p.0 as *const _));
        name.chars().filter(|c| c.is_ascii_alphanumeric() || " .-_()".contains(*c)).take(60).collect()
    }
}

/// What `probe` reports on Windows: whether a monitor can be duplicated and a hardware H.264 encoder exists, and the
/// encoder's name. Only enumerates (no device, no capture), so it is cheap and safe to call when the switch is on.
pub fn probe() -> Result<String, &'static str> {
    let monitors = enumerate().map(|l| l.len()).unwrap_or(0);
    if monitors == 0 {
        return Err("no monitor attached to the desktop");
    }
    let _mf = MediaFoundation::start().map_err(|_| "Media Foundation is not available")?;
    let enc = hardware_encoders(None);
    match enc.first() {
        Some(a) => Ok(friendly_name(a)),
        None => Err("no hardware H.264 encoder"),
    }
}

/// Sets one encoder property; drivers that do not know it keep their default, which is fine.
fn codec_set(api: &ICodecAPI, key: &GUID, value: VARIANT) {
    unsafe {
        let _ = api.SetValue(key, &value);
    }
}

/// The running encoder: an asynchronous hardware MFT, driven through its events without a thread of our own.
struct Encoder {
    activate: IMFActivate,
    mft: IMFTransform,
    events: IMFMediaEventGenerator,
    codec: Option<ICodecAPI>,
    /// The MFT asked for this many inputs and has not had them yet.
    need_input: u32,
    /// The MFT has this many outputs waiting.
    have_output: u32,
    /// The MFT allocates its own output samples (hardware MFTs do).
    provides_samples: bool,
    out_size: u32,
    /// SPS + PPS from the output type, put in front of a keyframe that lacks them.
    header: Vec<u8>,
    bitrate: u32,
}

impl Encoder {
    /// Opens the first hardware encoder on the card that takes the device, set up for low-latency CBR.
    fn open(manager: &IMFDXGIDeviceManager, luid: [u8; 8], width: u32, height: u32, kbps: u32) -> Result<Encoder, BackendError> {
        let mut last = BackendError::Unsupported("no hardware H.264 encoder");
        for activate in hardware_encoders(Some(luid)) {
            match Self::try_open(activate, manager, width, height, kbps) {
                Ok(e) => return Ok(e),
                Err(e) => last = e,
            }
        }
        Err(last)
    }

    fn try_open(activate: IMFActivate, manager: &IMFDXGIDeviceManager, width: u32, height: u32, kbps: u32) -> Result<Encoder, BackendError> {
        unsafe {
            let mft: IMFTransform = activate.ActivateObject().map_err(|e| failed("activate encoder", e))?;
            let shutdown = |e: BackendError| {
                let _ = activate.ShutdownObject();
                e
            };
            let attrs = mft.GetAttributes().map_err(|e| shutdown(failed("encoder attributes", e)))?;
            if attrs.GetUINT32(&MF_TRANSFORM_ASYNC).unwrap_or(0) == 1 {
                attrs.SetUINT32(&MF_TRANSFORM_ASYNC_UNLOCK, 1).map_err(|e| shutdown(failed("unlock encoder", e)))?;
            } else {
                // Hardware encoders are asynchronous; a synchronous one here would be a software fallback.
                return Err(shutdown(BackendError::Unsupported("the encoder is not a hardware one")));
            }
            let _ = attrs.SetUINT32(&MF_LOW_LATENCY, 1);
            mft.ProcessMessage(MFT_MESSAGE_SET_D3D_MANAGER, manager.as_raw() as usize).map_err(|e| shutdown(failed("encoder device", e)))?;

            let size = ((width as u64) << 32) | height as u64;
            let rate = ((FPS as u64) << 32) | 1;
            let out = MFCreateMediaType().map_err(|e| shutdown(failed("output type", e)))?;
            let set_out = || -> windows::core::Result<()> {
                out.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
                out.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_H264)?;
                out.SetUINT32(&MF_MT_AVG_BITRATE, kbps * 1000)?;
                out.SetUINT64(&MF_MT_FRAME_SIZE, size)?;
                out.SetUINT64(&MF_MT_FRAME_RATE, rate)?;
                out.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)?;
                out.SetUINT32(&MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_Main.0 as u32)?;
                // Output type first: encoders only list their input types once it is set.
                mft.SetOutputType(0, &out, 0)
            };
            set_out().map_err(|e| shutdown(failed("set output type", e)))?;
            let input = MFCreateMediaType().map_err(|e| shutdown(failed("input type", e)))?;
            let set_in = || -> windows::core::Result<()> {
                input.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
                input.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_NV12)?;
                input.SetUINT64(&MF_MT_FRAME_SIZE, size)?;
                input.SetUINT64(&MF_MT_FRAME_RATE, rate)?;
                input.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)?;
                mft.SetInputType(0, &input, 0)
            };
            set_in().map_err(|e| shutdown(failed("set input type", e)))?;

            let codec = mft.cast::<ICodecAPI>().ok();
            if let Some(c) = &codec {
                codec_set(c, &CODECAPI_AVLowLatencyMode, VARIANT::from(true));
                codec_set(c, &CODECAPI_AVEncCommonRateControlMode, VARIANT::from(eAVEncCommonRateControlMode_CBR.0 as u32));
                codec_set(c, &CODECAPI_AVEncCommonMeanBitRate, VARIANT::from(kbps * 1000));
                codec_set(c, &CODECAPI_AVEncMPVGOPSize, VARIANT::from(GOP));
                codec_set(c, &CODECAPI_AVEncMPVDefaultBPictureCount, VARIANT::from(0u32));
            }
            let info = mft.GetOutputStreamInfo(0).map_err(|e| shutdown(failed("output info", e)))?;
            let provides = info.dwFlags & (MFT_OUTPUT_STREAM_PROVIDES_SAMPLES.0 | MFT_OUTPUT_STREAM_CAN_PROVIDE_SAMPLES.0) as u32 != 0;
            let events = mft.cast::<IMFMediaEventGenerator>().map_err(|e| shutdown(failed("encoder events", e)))?;
            let start = || -> windows::core::Result<()> {
                mft.ProcessMessage(MFT_MESSAGE_COMMAND_FLUSH, 0)?;
                mft.ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0)?;
                mft.ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0)
            };
            start().map_err(|e| shutdown(failed("start encoder", e)))?;
            let header = Self::sequence_header(&mft);
            Ok(Encoder { activate, mft, events, codec, need_input: 0, have_output: 0, provides_samples: provides, out_size: info.cbSize.max(width * height), header, bitrate: kbps })
        }
    }

    /// The SPS + PPS the encoder put in its output type, when it did.
    fn sequence_header(mft: &IMFTransform) -> Vec<u8> {
        unsafe {
            let Ok(t) = mft.GetOutputCurrentType(0) else { return Vec::new() };
            let mut p: *mut u8 = std::ptr::null_mut();
            let mut n = 0u32;
            if t.GetAllocatedBlob(&MF_MT_MPEG_SEQUENCE_HEADER, &mut p, &mut n).is_err() || p.is_null() {
                return Vec::new();
            }
            let v = std::slice::from_raw_parts(p, n as usize).to_vec();
            CoTaskMemFree(Some(p as *const _));
            v
        }
    }

    /// Reads the events waiting (never blocks).
    fn pump(&mut self) -> Result<(), BackendError> {
        loop {
            let ev = match unsafe { self.events.GetEvent(MF_EVENT_FLAG_NO_WAIT) } {
                Ok(ev) => ev,
                Err(e) if e.code() == MF_E_NO_EVENTS_AVAILABLE => return Ok(()),
                Err(e) => return Err(failed("encoder event", e)),
            };
            match unsafe { ev.GetType() } {
                Ok(t) if t == METransformNeedInput.0 as u32 => self.need_input += 1,
                Ok(t) if t == METransformHaveOutput.0 as u32 => self.have_output += 1,
                _ => {}
            }
        }
    }

    fn force_keyframe(&self) {
        if let Some(c) = &self.codec {
            codec_set(c, &CODECAPI_AVEncVideoForceKeyFrame, VARIANT::from(1u32));
        }
    }

    fn set_bitrate(&mut self, kbps: u32) {
        if kbps != self.bitrate {
            self.bitrate = kbps;
            if let Some(c) = &self.codec {
                codec_set(c, &CODECAPI_AVEncCommonMeanBitRate, VARIANT::from(kbps * 1000));
            }
        }
    }

    /// Hands one NV12 texture to the encoder (waits up to `deadline` for it to ask for input).
    fn feed(&mut self, nv12: &ID3D11Texture2D, time_100ns: i64, deadline: Instant) -> Result<bool, BackendError> {
        while self.need_input == 0 {
            self.pump()?;
            if self.need_input > 0 {
                break;
            }
            if Instant::now() >= deadline {
                return Ok(false);
            }
            std::thread::sleep(Duration::from_millis(1));
        }
        unsafe {
            let buffer = MFCreateDXGISurfaceBuffer(&ID3D11Texture2D::IID, nv12, 0, false).map_err(|e| failed("surface buffer", e))?;
            if let Ok(b2) = buffer.cast::<IMF2DBuffer>() {
                if let Ok(n) = b2.GetContiguousLength() {
                    let _ = buffer.SetCurrentLength(n);
                }
            }
            let sample = MFCreateSample().map_err(|e| failed("sample", e))?;
            sample.AddBuffer(&buffer).map_err(|e| failed("sample buffer", e))?;
            let _ = sample.SetSampleTime(time_100ns);
            let _ = sample.SetSampleDuration(10_000_000 / FPS as i64);
            self.mft.ProcessInput(0, &sample, 0).map_err(|e| failed("encode", e))?;
        }
        self.need_input -= 1;
        Ok(true)
    }

    /// Takes one encoded access unit, waiting up to `deadline`; None when the encoder has nothing yet.
    fn take(&mut self, deadline: Instant) -> Result<Option<Vec<u8>>, BackendError> {
        loop {
            self.pump()?;
            if self.have_output > 0 {
                self.have_output -= 1;
                if let Some(au) = self.process_output()? {
                    return Ok(Some(plan::with_parameter_sets(au, &self.header)));
                }
                continue;
            }
            if Instant::now() >= deadline {
                return Ok(None);
            }
            std::thread::sleep(Duration::from_millis(1));
        }
    }

    fn process_output(&mut self) -> Result<Option<Vec<u8>>, BackendError> {
        unsafe {
            let own = if self.provides_samples {
                None
            } else {
                let s = MFCreateSample().map_err(|e| failed("output sample", e))?;
                let b = MFCreateMemoryBuffer(self.out_size).map_err(|e| failed("output buffer", e))?;
                s.AddBuffer(&b).map_err(|e| failed("output buffer", e))?;
                Some(s)
            };
            let mut buf = [MFT_OUTPUT_DATA_BUFFER { dwStreamID: 0, pSample: ManuallyDrop::new(own), dwStatus: 0, pEvents: ManuallyDrop::new(None) }];
            let mut status = 0u32;
            let r = self.mft.ProcessOutput(0, &mut buf, &mut status);
            // Whatever the result, the references in the struct are ours to release.
            let sample = ManuallyDrop::take(&mut buf[0].pSample);
            drop(ManuallyDrop::take(&mut buf[0].pEvents));
            match r {
                Ok(()) => {}
                Err(e) if e.code() == MF_E_TRANSFORM_STREAM_CHANGE => {
                    // The encoder changed its output (e.g. new SPS): accept its type and read the header again.
                    let t = self.mft.GetOutputAvailableType(0, 0).map_err(|e| failed("stream change", e))?;
                    self.mft.SetOutputType(0, &t, 0).map_err(|e| failed("stream change", e))?;
                    self.header = Self::sequence_header(&self.mft);
                    return Ok(None);
                }
                Err(e) if e.code() == MF_E_TRANSFORM_NEED_MORE_INPUT => return Ok(None),
                Err(e) => return Err(failed("encoder output", e)),
            }
            let Some(sample) = sample else { return Ok(None) };
            let mb = sample.ConvertToContiguousBuffer().map_err(|e| failed("output bytes", e))?;
            let mut p: *mut u8 = std::ptr::null_mut();
            let mut len = 0u32;
            mb.Lock(&mut p, None, Some(&mut len)).map_err(|e| failed("output lock", e))?;
            let data = if p.is_null() { Vec::new() } else { std::slice::from_raw_parts(p, len as usize).to_vec() };
            let _ = mb.Unlock();
            Ok(if data.is_empty() { None } else { Some(data) })
        }
    }
}

impl Drop for Encoder {
    fn drop(&mut self) {
        unsafe {
            let _ = self.mft.ProcessMessage(MFT_MESSAGE_NOTIFY_END_OF_STREAM, 0);
            let _ = self.mft.ProcessMessage(MFT_MESSAGE_NOTIFY_END_STREAMING, 0);
            let _ = self.mft.ProcessMessage(MFT_MESSAGE_COMMAND_FLUSH, 0);
            let _ = self.activate.ShutdownObject();
        }
    }
}

/// Everything one capture of one monitor holds on the GPU. Field order is drop order: encoder before the device.
/// What a duplication's pictures look like.
fn duplication_mode(d: &DXGI_OUTDUPL_DESC) -> (u32, u32, i32) {
    (d.ModeDesc.Width, d.ModeDesc.Height, d.Rotation.0)
}

struct Capture {
    encoder: Encoder,
    dup: Option<IDXGIOutputDuplication>,
    /// The duplication's width, height and rotation at `start`: the textures and the processor were made for them.
    mode: (u32, u32, i32),
    output1: IDXGIOutput1,
    context: ID3D11DeviceContext,
    video_context: ID3D11VideoContext,
    processor: ID3D11VideoProcessor,
    input_view: ID3D11VideoProcessorInputView,
    output_view: ID3D11VideoProcessorOutputView,
    /// Our copy of the last desktop picture (BGRA, the duplication's size).
    bgra: ID3D11Texture2D,
    /// The picture the encoder reads (NV12, the encoded size).
    nv12: ID3D11Texture2D,
    _manager: IMFDXGIDeviceManager,
    device: ID3D11Device,
    width: u32,
    height: u32,
    /// A picture was captured since start (so a forced keyframe can re-encode it when the screen is still).
    have_picture: bool,
    /// When the input whose output has not come back yet went to the encoder.
    in_flight: Option<Instant>,
    started: Instant,
    _mf: MediaFoundation,
}

impl Capture {
    fn open(found: &Found, kbps: u32) -> Result<Capture, BackendError> {
        let mf = MediaFoundation::start()?;
        unsafe {
            let luid_raw = found.adapter.GetDesc1().map_err(|e| failed("adapter", e))?.AdapterLuid;
            let mut luid = [0u8; 8];
            luid[..4].copy_from_slice(&luid_raw.LowPart.to_le_bytes());
            luid[4..].copy_from_slice(&luid_raw.HighPart.to_le_bytes());

            let mut device: Option<ID3D11Device> = None;
            let mut context: Option<ID3D11DeviceContext> = None;
            D3D11CreateDevice(
                &found.adapter,
                D3D_DRIVER_TYPE_UNKNOWN,
                HMODULE::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT,
                Some(&[D3D_FEATURE_LEVEL_11_1, D3D_FEATURE_LEVEL_11_0]),
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut context),
            )
            .map_err(|e| failed("D3D11 device", e))?;
            let device = device.ok_or(BackendError::Failed("D3D11 device".into()))?;
            let context = context.ok_or(BackendError::Failed("D3D11 context".into()))?;
            // The encoder uses the device from its own threads.
            if let Ok(mt) = device.cast::<ID3D11Multithread>() {
                let _ = mt.SetMultithreadProtected(true);
            }

            let output1: IDXGIOutput1 = found.dxgi_output.cast().map_err(|e| failed("output", e))?;
            let dup = output1.DuplicateOutput(&device).map_err(|e| failed("duplicate output", e))?;
            let dd = dup.GetDesc();
            let mode = duplication_mode(&dd);
            let turn = Turn::from_dxgi(dd.Rotation.0);
            let (tex_w, tex_h) = (dd.ModeDesc.Width, dd.ModeDesc.Height);
            let (desk_w, desk_h) = if turn.swaps_sides() { (tex_h, tex_w) } else { (tex_w, tex_h) };
            let (width, height) = plan::encode_size(desk_w, desk_h, plan::MAX_SIDE);

            let texture = |w: u32, h: u32, format, bind: D3D11_BIND_FLAG| -> Result<ID3D11Texture2D, BackendError> {
                let desc = D3D11_TEXTURE2D_DESC {
                    Width: w,
                    Height: h,
                    MipLevels: 1,
                    ArraySize: 1,
                    Format: format,
                    SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                    Usage: D3D11_USAGE_DEFAULT,
                    BindFlags: bind.0 as u32,
                    CPUAccessFlags: 0,
                    MiscFlags: 0,
                };
                let mut t: Option<ID3D11Texture2D> = None;
                device.CreateTexture2D(&desc, None, Some(&mut t)).map_err(|e| failed("texture", e))?;
                t.ok_or(BackendError::Failed("texture".into()))
            };
            let bgra = texture(tex_w, tex_h, DXGI_FORMAT_B8G8R8A8_UNORM, D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE)?;
            let nv12 = texture(width, height, DXGI_FORMAT_NV12, D3D11_BIND_RENDER_TARGET)?;

            let video_device: ID3D11VideoDevice = device.cast().map_err(|e| failed("video device", e))?;
            let video_context: ID3D11VideoContext = context.cast().map_err(|e| failed("video context", e))?;
            let rate = DXGI_RATIONAL { Numerator: FPS, Denominator: 1 };
            let content = D3D11_VIDEO_PROCESSOR_CONTENT_DESC {
                InputFrameFormat: D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
                InputFrameRate: rate,
                InputWidth: tex_w,
                InputHeight: tex_h,
                OutputFrameRate: rate,
                OutputWidth: width,
                OutputHeight: height,
                Usage: D3D11_VIDEO_USAGE_OPTIMAL_SPEED,
            };
            let vp_enum = video_device.CreateVideoProcessorEnumerator(&content).map_err(|e| failed("video processor", e))?;
            let processor = video_device.CreateVideoProcessor(&vp_enum, 0).map_err(|e| failed("video processor", e))?;
            let in_desc = D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC { FourCC: 0, ViewDimension: D3D11_VPIV_DIMENSION_TEXTURE2D, ..Default::default() };
            let mut input_view = None;
            video_device.CreateVideoProcessorInputView(&bgra, &vp_enum, &in_desc, Some(&mut input_view)).map_err(|e| failed("input view", e))?;
            let out_desc = D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC { ViewDimension: D3D11_VPOV_DIMENSION_TEXTURE2D, ..Default::default() };
            let mut output_view = None;
            video_device.CreateVideoProcessorOutputView(&nv12, &vp_enum, &out_desc, Some(&mut output_view)).map_err(|e| failed("output view", e))?;
            let (input_view, output_view) = match (input_view, output_view) {
                (Some(i), Some(o)) => (i, o),
                _ => return Err(BackendError::Failed("video processor views".into())),
            };
            if turn != Turn::None {
                video_context.VideoProcessorSetStreamRotation(&processor, 0, true, D3D11_VIDEO_PROCESSOR_ROTATION(turn.processor_rotation()));
            }
            // Desktop pictures are full-range RGB; let the processor scale the whole picture with no auto changes.
            video_context.VideoProcessorSetStreamAutoProcessingMode(&processor, 0, false);

            let mut token = 0u32;
            let mut manager: Option<IMFDXGIDeviceManager> = None;
            MFCreateDXGIDeviceManager(&mut token, &mut manager).map_err(|e| failed("device manager", e))?;
            let manager = manager.ok_or(BackendError::Failed("device manager".into()))?;
            manager.ResetDevice(&device, token).map_err(|e| failed("device manager", e))?;
            let encoder = Encoder::open(&manager, luid, width, height, kbps)?;

            Ok(Capture {
                encoder,
                dup: Some(dup),
                mode,
                output1,
                context,
                video_context,
                processor,
                input_view,
                output_view,
                bgra,
                nv12,
                _manager: manager,
                device,
                width,
                height,
                have_picture: false,
                in_flight: None,
                started: Instant::now(),
                _mf: mf,
            })
        }
    }

    /// Waits up to `timeout_ms` for a changed screen, copies it to our texture. Returns whether a new picture came.
    fn grab(&mut self, timeout_ms: u32) -> Result<bool, BackendError> {
        unsafe {
            if self.dup.is_none() {
                // Lost earlier (desktop switch, UAC prompt, display mode change): try to duplicate again.
                let dup = self.output1.DuplicateOutput(&self.device).map_err(|e| failed("duplicate output again", e))?;
                // CopyResource ignores two sizes, so another mode would freeze the picture: stop, the next start fits it.
                if duplication_mode(&dup.GetDesc()) != self.mode {
                    return Err(BackendError::Failed("the display mode changed".into()));
                }
                self.dup = Some(dup);
                self.have_picture = false;
            }
            let Some(dup) = self.dup.as_ref() else { return Ok(false) };
            let mut info = DXGI_OUTDUPL_FRAME_INFO::default();
            let mut resource: Option<IDXGIResource> = None;
            match dup.AcquireNextFrame(timeout_ms, &mut info, &mut resource) {
                Ok(()) => {}
                Err(e) if e.code() == DXGI_ERROR_WAIT_TIMEOUT => return Ok(false),
                Err(e) if e.code() == DXGI_ERROR_ACCESS_LOST => {
                    self.dup = None;
                    return Ok(false);
                }
                Err(e) => return Err(failed("next frame", e)),
            }
            // A mouse-only update keeps the old picture; the first frame always carries the desktop.
            let changed = info.LastPresentTime != 0 || !self.have_picture;
            let copied = match (changed, resource.as_ref().and_then(|r| r.cast::<ID3D11Texture2D>().ok())) {
                (true, Some(tex)) => {
                    self.context.CopyResource(&self.bgra, &tex);
                    true
                }
                _ => false,
            };
            let _ = dup.ReleaseFrame();
            if copied {
                self.have_picture = true;
            }
            Ok(copied)
        }
    }

    /// Turns our BGRA copy into the encoder's NV12 picture (GPU only).
    fn convert(&self) -> Result<(), BackendError> {
        let stream = D3D11_VIDEO_PROCESSOR_STREAM { Enable: true.into(), pInputSurface: ManuallyDrop::new(Some(self.input_view.clone())), ..Default::default() };
        let streams = [stream];
        let r = unsafe { self.video_context.VideoProcessorBlt(&self.processor, &self.output_view, 0, &streams) };
        let [mut s] = streams;
        unsafe { ManuallyDrop::drop(&mut s.pInputSurface) };
        r.map_err(|e| failed("convert", e))
    }

    fn next(&mut self, timeout_ms: u32, key: bool) -> Result<Option<Vec<u8>>, BackendError> {
        // One picture in the encoder at a time: the NV12 texture is not touched while it may still be read.
        if let Some(since) = self.in_flight {
            let got = self.encoder.take(Instant::now() + ENCODE_WAIT)?;
            if got.is_some() {
                self.in_flight = None;
            } else if since.elapsed() > STALL {
                self.in_flight = None;
                return Err(BackendError::Failed("the encoder stalled".into()));
            }
            return Ok(got);
        }
        let new = self.grab(timeout_ms)?;
        if !new && !(key && self.have_picture) {
            return Ok(None);
        }
        self.convert()?;
        if key {
            self.encoder.force_keyframe();
        }
        let t = (self.started.elapsed().as_nanos() / 100) as i64;
        let deadline = Instant::now() + ENCODE_WAIT;
        if !self.encoder.feed(&self.nv12, t, deadline)? {
            return Err(BackendError::Failed("the encoder took no input".into()));
        }
        self.in_flight = Some(Instant::now());
        let got = self.encoder.take(deadline)?;
        if got.is_some() {
            self.in_flight = None;
        }
        Ok(got)
    }
}

/// DXGI + Media Foundation behind the backend seam. Holds GPU objects only between `start` and `stop`.
pub struct WinBackend {
    capture: Option<Capture>,
    outputs: Option<(Instant, Vec<Output>)>,
    key_next: bool,
    bitrate: u32,
}

// SAFETY: the binding keeps the one backend behind a mutex, so it is used by one thread at a time. D3D11 (with
// multithread protection on) and Media Foundation objects are free-threaded COM objects, safe to use from any thread.
unsafe impl Send for WinBackend {}

impl WinBackend {
    /// Creates nothing yet: the GPU work starts in `start`.
    pub fn new() -> Self {
        WinBackend { capture: None, outputs: None, key_next: true, bitrate: 3000 }
    }
}

impl Default for WinBackend {
    fn default() -> Self {
        Self::new()
    }
}

impl Backend for WinBackend {
    fn outputs(&mut self) -> Result<Vec<Output>, BackendError> {
        if let Some((at, list)) = &self.outputs {
            if at.elapsed() < OUTPUTS_TTL {
                return Ok(list.clone());
            }
        }
        let list: Vec<Output> = enumerate().map_err(|e| failed("monitors", e))?.into_iter().map(|f| f.output).collect();
        self.outputs = Some((Instant::now(), list.clone()));
        Ok(list)
    }

    fn start(&mut self, output_id: &str) -> Result<(), BackendError> {
        self.stop();
        plan::parse_output_id(output_id).ok_or(BackendError::NoSuchOutput)?;
        self.outputs = None;
        let found = enumerate().map_err(|e| failed("monitors", e))?.into_iter().find(|f| f.output.id == output_id).ok_or(BackendError::NoSuchOutput)?;
        self.capture = Some(Capture::open(&found, self.bitrate)?);
        self.key_next = true;
        Ok(())
    }

    fn next_frame(&mut self, timeout_ms: u32) -> Result<Option<Frame>, BackendError> {
        let cap = self.capture.as_mut().ok_or(BackendError::Closed)?;
        let key = self.key_next;
        let Some(data) = cap.next(timeout_ms, key)? else { return Ok(None) };
        let is_key = annexb::is_keyframe(&data);
        if is_key {
            self.key_next = false;
        }
        let codec = if is_key { annexb::codec_string(&data) } else { None };
        Ok(Some(Frame { width: cap.width, height: cap.height, data, key: is_key, codec }))
    }

    fn force_keyframe(&mut self) {
        self.key_next = true;
    }

    fn set_bitrate(&mut self, kbps: u32) {
        self.bitrate = kbps;
        if let Some(c) = self.capture.as_mut() {
            c.encoder.set_bitrate(kbps);
        }
    }

    fn stop(&mut self) {
        self.capture = None;
    }
}

impl Drop for WinBackend {
    fn drop(&mut self) {
        self.stop();
    }
}

