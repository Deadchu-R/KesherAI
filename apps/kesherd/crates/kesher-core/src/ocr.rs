//! Text from a picture by the Tesseract program (RUST_SPLIT LIB-12): found at its usual places, run with a fixed
//! argument list and no shell, the picture on its input and the text on its output, with limits on size and time.
//!
//! Library only: nothing calls it yet.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

/// The largest picture given to the program, the most text and error output read from it, and its time.
const MAX_PICTURE: usize = 32 << 20;
const MAX_TEXT: usize = 4 << 20;
const MAX_ERRORS: usize = 16 << 10;
pub const TIME_LIMIT: Duration = Duration::from_secs(120);

const INSTALL: &str = "Reading text from pictures needs the Tesseract program, and it was not found. Install it (Windows: the UB Mannheim installer, with the Hebrew language ticked; Linux: apt install tesseract-ocr tesseract-ocr-heb; macOS: brew install tesseract tesseract-lang) and try again.";

/// The program. `before` is only for the tests' stand-in.
#[derive(Debug, Clone)]
pub struct Tesseract {
    program: PathBuf,
    before: Vec<String>,
}

/// Where Tesseract may be, in order: the Windows installer's folders, then the absolute folders of `PATH` (a relative
/// one would run a program out of the current folder), then the usual Unix places. `var` reads an environment variable.
fn places(windows: bool, var: &dyn Fn(&str) -> Option<String>) -> Vec<PathBuf> {
    let file = if windows { "tesseract.exe" } else { "tesseract" };
    let mut found = Vec::new();
    if windows {
        for (name, rest) in [("ProgramFiles", "Tesseract-OCR"), ("ProgramFiles(x86)", "Tesseract-OCR"), ("LOCALAPPDATA", "Programs/Tesseract-OCR")] {
            found.extend(var(name).map(|base| PathBuf::from(base).join(rest)));
        }
    }
    found.extend(std::env::split_paths(&var("PATH").unwrap_or_default()));
    if !windows {
        found.extend(["/usr/bin", "/usr/local/bin", "/opt/homebrew/bin"].map(PathBuf::from));
    }
    found.into_iter().filter(|d| d.is_absolute()).map(|d| d.join(file)).collect()
}

/// `heb+eng`: language names joined by `+`, nothing that could be read as an option or a path.
fn languages_ok(languages: &str) -> bool {
    languages.len() <= 64 && languages.split('+').all(|l| !l.is_empty() && l.bytes().all(|b| b.is_ascii_alphabetic() || b == b'_'))
}

/// PNG, JPEG, WebP, TIFF or BMP by its first bytes. Tesseract reads anything else as a list of file names to open.
fn is_picture(data: &[u8]) -> bool {
    let starts: [&[u8]; 5] = [b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff", b"II*\0", b"MM\0*", b"BM"];
    starts.iter().any(|s| data.starts_with(s)) || (data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP"))
}

/// Reads up to `max` bytes and drops the rest, so the program is never left blocked on a full pipe.
fn read_capped(mut from: impl Read, max: usize) -> (Vec<u8>, bool) {
    let (mut kept, mut over, mut piece) = (Vec::new(), false, [0; 8192]);
    while let Ok(n @ 1..) = from.read(&mut piece) {
        let room = max - kept.len();
        over |= n > room;
        kept.extend_from_slice(&piece[..n.min(room)]);
    }
    (kept, over)
}

impl Tesseract {
    /// The installed program.
    ///
    /// # Errors
    /// Not found: the text says how to install it.
    pub fn find() -> Result<Tesseract, &'static str> {
        Tesseract::first(&places(cfg!(windows), &|name| std::env::var(name).ok()))
    }

    fn first(places: &[PathBuf]) -> Result<Tesseract, &'static str> {
        let program = places.iter().find(|p| p.is_file()).ok_or(INSTALL)?;
        Ok(Tesseract { program: program.clone(), before: Vec::new() })
    }

    /// The program's file.
    pub fn program(&self) -> &Path {
        &self.program
    }

    /// The text of a picture in the languages (`heb+eng`).
    ///
    /// # Errors
    /// A bad language name or input, a program that cannot run, fails, lacks a language or takes too long, or too much
    /// text. No error repeats the program's output.
    pub fn read(&self, picture: &[u8], languages: &str) -> Result<String, String> {
        self.read_within(picture, languages, TIME_LIMIT)
    }

    fn read_within(&self, picture: &[u8], languages: &str, time: Duration) -> Result<String, String> {
        if !languages_ok(languages) {
            return Err("not a list of language names".into());
        }
        if picture.len() > MAX_PICTURE || !is_picture(picture) {
            return Err("not a picture that can be read, or too big".into());
        }
        let mut command = Command::new(&self.program);
        command.args(&self.before).args(["stdin", "stdout", "-l", languages]);
        // One core for the program; kesherd's token stays with kesherd.
        command.env("OMP_THREAD_LIMIT", "1").env_remove("KESHERD_TOKEN");
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000); // CREATE_NO_WINDOW
        let mut child = command.spawn().map_err(|e| if e.kind() == std::io::ErrorKind::NotFound { INSTALL.to_string() } else { "Tesseract could not be started".to_string() })?;
        let (Some(mut input), Some(output), Some(errors)) = (child.stdin.take(), child.stdout.take(), child.stderr.take()) else {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Tesseract could not be started".into());
        };
        let data = picture.to_vec();
        // Its own thread: a program that does not read must not hold the time limit off. A write that fails shows in
        // the exit code.
        thread::spawn(move || input.write_all(&data));
        let output = thread::spawn(move || read_capped(output, MAX_TEXT));
        let errors = thread::spawn(move || read_capped(errors, MAX_ERRORS));
        let end = Instant::now() + time;
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break Some(status),
                Ok(None) if Instant::now() < end => thread::sleep(Duration::from_millis(10)),
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    break None;
                }
            }
        };
        let Some(status) = status else { return Err("reading the text took too long and was stopped".into()) };
        let (text, over) = output.join().map_err(|_| "Tesseract's answer could not be read")?;
        let (errors, _) = errors.join().map_err(|_| "Tesseract's answer could not be read")?;
        if !status.success() {
            return Err(if String::from_utf8_lossy(&errors).contains("Failed loading language") {
                format!("Tesseract has no data for one of the languages {languages}. Add it (Windows: run the installer again and tick it; Linux: apt install tesseract-ocr-heb).")
            } else {
                "Tesseract could not read the picture".into()
            });
        }
        if over {
            return Err("the picture holds too much text".into());
        }
        Ok(String::from_utf8_lossy(&text).trim().to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\nrest";

    #[test]
    fn a_missing_program_says_how_to_install_it() {
        let none = Tesseract::first(&[PathBuf::from("/nowhere/tesseract")]).unwrap_err();
        assert!(none.contains("Install it") && none.contains("tesseract-ocr-heb"), "{none}");
        let gone = Tesseract { program: PathBuf::from("/nowhere/tesseract"), before: Vec::new() };
        assert_eq!(gone.read(PNG, "heb+eng").unwrap_err(), INSTALL);
    }

    #[test]
    fn it_is_looked_for_in_absolute_folders_only() {
        // What is absolute, and how `PATH` is split, is the running system's: the folders are written as it writes them.
        let root = if cfg!(windows) { "C:" } else { "" };
        let bin = format!("{root}/opt/x/bin");
        let path = std::env::join_paths(["bin", ".", "", &bin]).unwrap().into_string().unwrap();
        let unix = places(false, &|n| (n == "PATH").then(|| path.clone()));
        assert_eq!(unix.first(), Some(&PathBuf::from(&bin).join("tesseract")));
        assert_eq!(unix.contains(&PathBuf::from("/usr/bin/tesseract")), cfg!(unix));
        assert!(unix.iter().all(|p| p.is_absolute()));
        let windows = places(true, &|n| (n == "ProgramFiles").then(|| format!("{root}/pf")));
        assert_eq!(windows, [PathBuf::from(format!("{root}/pf")).join("Tesseract-OCR").join("tesseract.exe")]);
    }

    #[test]
    fn only_pictures_and_language_names_reach_it() {
        for good in ["eng", "heb+eng", "chi_sim"] {
            assert!(languages_ok(good), "{good}");
        }
        for bad in ["", "+", "eng+", "-l", "../heb", "heb eng", "eng;x"] {
            assert!(!languages_ok(bad), "{bad}");
        }
        for picture in [PNG, b"\xff\xd8\xff\xe0", b"II*\0..", b"RIFF1234WEBPVP8 ", b"BM.."] {
            assert!(is_picture(picture));
        }
        for other in [&b"/etc/passwd\n"[..], b"https://x/y.png", b"%PDF-1.7", b"RIFF1234WAVE", b""] {
            assert!(!is_picture(other));
        }
    }

    /// A shell script in the program's place.
    #[cfg(unix)]
    mod with_a_fake_program {
        use super::*;

        fn run(script: &str, time: Duration) -> Result<String, String> {
            let fake = Tesseract { program: PathBuf::from("/bin/sh"), before: vec!["-c".into(), script.into(), "tesseract".into()] };
            fake.read_within(PNG, "heb+eng", time)
        }

        const LONG: Duration = Duration::from_secs(30);

        #[test]
        fn it_gets_the_picture_and_the_fixed_arguments() {
            let got = run("printf '%s|' \"$@\"; cat | wc -c; printf 'שלום\\n\\n'", LONG).unwrap();
            let lines: Vec<&str> = got.lines().map(str::trim).collect();
            assert_eq!(lines, ["stdin|stdout|-l|heb+eng|12", "שלום"]);
        }

        #[test]
        fn failures_are_told_apart_and_its_output_is_not_repeated() {
            let missing = run("echo \"Failed loading language 'heb'\" >&2; exit 1", LONG).unwrap_err();
            assert!(missing.contains("no data for one of the languages"), "{missing}");
            assert_eq!(run("echo secret >&2; exit 2", LONG).unwrap_err(), "Tesseract could not read the picture");
            assert!(run("exec sleep 20", Duration::from_millis(100)).unwrap_err().contains("too long"));
            assert!(run("head -c 5000000 /dev/zero", LONG).unwrap_err().contains("too much text"));
        }
    }
}
