use std::ffi::{CStr, CString, c_char, c_double, c_int, c_void};
use std::path::Path;
use std::ptr::{null, null_mut};

use crate::{Error, Result};

type Db = *mut c_void;
type Stmt = *mut c_void;
type Destructor = Option<unsafe extern "C" fn(*mut c_void)>;
type ExecCallback =
    Option<unsafe extern "C" fn(*mut c_void, c_int, *mut *mut c_char, *mut *mut c_char) -> c_int>;
const ROW: c_int = 100;
const DONE: c_int = 101;

// Keep each symbol's ABI next to its name and keep the library alive with its function pointers.
macro_rules! sqlite_api {
    ($(fn $name:ident($($arg:ty),*) -> $ret:ty;)*) => {
        struct Api {
            $($name: unsafe extern "C" fn($($arg),*) -> $ret,)*
            _library: Library,
        }

        impl Api {
            fn load(path: &Path) -> Result<Self> {
                let library = Library::open(path)?;
                Ok(Self {
                    $($name: unsafe {
                        // SQLite publishes the C signatures declared below.
                        std::mem::transmute::<*mut c_void, unsafe extern "C" fn($($arg),*) -> $ret>(
                            library.symbol(concat!("sqlite3_", stringify!($name), "\0").as_bytes())?
                        )
                    },)*
                    _library: library,
                })
            }
        }
    };
}

sqlite_api! {
    fn open_v2(*const c_char, *mut Db, c_int, *const c_char) -> c_int;
    fn close(Db) -> c_int;
    fn errmsg(Db) -> *const c_char;
    fn busy_timeout(Db, c_int) -> c_int;
    fn enable_load_extension(Db, c_int) -> c_int;
    fn load_extension(Db, *const c_char, *const c_char, *mut *mut c_char) -> c_int;
    fn exec(Db, *const c_char, ExecCallback, *mut c_void, *mut *mut c_char) -> c_int;
    fn prepare_v2(Db, *const c_char, c_int, *mut Stmt, *mut *const c_char) -> c_int;
    fn finalize(Stmt) -> c_int;
    fn reset(Stmt) -> c_int;
    fn bind_int64(Stmt, c_int, i64) -> c_int;
    fn bind_text(Stmt, c_int, *const c_char, c_int, Destructor) -> c_int;
    fn bind_blob(Stmt, c_int, *const c_void, c_int, Destructor) -> c_int;
    fn step(Stmt) -> c_int;
    fn column_int64(Stmt, c_int) -> i64;
    fn column_double(Stmt, c_int) -> c_double;
    fn column_text(Stmt, c_int) -> *const u8;
    fn column_bytes(Stmt, c_int) -> c_int;
    fn last_insert_rowid(Db) -> i64;
}

pub(crate) struct Connection {
    api: Api,
    raw: Db,
}

impl Connection {
    // The caller supplies trusted native binaries that implement the SQLite and sqlite-vec ABIs.
    pub(crate) unsafe fn open(db: &Path, sqlite: &Path, vec: &Path) -> Result<Self> {
        let api = Api::load(sqlite)?;
        let filename = utf8_path(db)?;
        let extension = utf8_path(vec)?;
        let mut raw = null_mut();
        const READWRITE_CREATE: c_int = 0x02 | 0x04;
        let rc = unsafe { (api.open_v2)(filename.as_ptr(), &mut raw, READWRITE_CREATE, null()) };
        if raw.is_null() {
            return Err(Error::Sqlite { code: rc, message: "could not allocate connection".into() });
        }
        let connection = Self { api, raw };
        connection.check(rc)?;
        unsafe {
            connection.check((connection.api.busy_timeout)(raw, 5_000))?;
            connection.check((connection.api.enable_load_extension)(raw, 1))?;
            let loaded = connection.check((connection.api.load_extension)(
                raw, extension.as_ptr(), c"sqlite3_vec_init".as_ptr(), null_mut(),
            ));
            let disabled = connection.check((connection.api.enable_load_extension)(raw, 0));
            loaded?;
            disabled?;
        }
        Ok(connection)
    }

    fn check(&self, code: c_int) -> Result<()> {
        if code == 0 {
            return Ok(());
        }
        let message = unsafe { CStr::from_ptr((self.api.errmsg)(self.raw)) }
            .to_string_lossy()
            .into_owned();
        Err(Error::Sqlite { code, message })
    }

    pub(crate) fn exec(&self, sql: &str) -> Result<()> {
        let sql = c_string(sql.as_bytes())?;
        self.check(unsafe {
            (self.api.exec)(self.raw, sql.as_ptr(), None, null_mut(), null_mut())
        })
    }

    pub(crate) fn prepare(&self, sql: &str) -> Result<Statement<'_>> {
        let sql = c_string(sql.as_bytes())?;
        let mut raw = null_mut();
        self.check(unsafe {
            (self.api.prepare_v2)(self.raw, sql.as_ptr(), -1, &mut raw, null_mut())
        })?;
        if raw.is_null() {
            return Err(Error::Invalid("expected a SQL statement"));
        }
        Ok(Statement { db: self, raw })
    }

    pub(crate) fn transaction<T>(
        &self,
        begin: &str,
        action: impl FnOnce() -> Result<T>,
    ) -> Result<T> {
        self.exec(begin)?;
        struct Rollback<'a>(&'a Connection);
        impl Drop for Rollback<'_> {
            fn drop(&mut self) {
                let _ = self.0.exec("ROLLBACK");
            }
        }
        let rollback = Rollback(self);
        let value = action()?;
        self.exec("COMMIT")?;
        std::mem::forget(rollback);
        Ok(value)
    }

    pub(crate) fn last_insert_rowid(&self) -> i64 {
        unsafe { (self.api.last_insert_rowid)(self.raw) }
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        unsafe { (self.api.close)(self.raw) };
    }
}

pub(crate) struct Statement<'a> {
    db: &'a Connection,
    raw: Stmt,
}

impl Statement<'_> {
    pub(crate) fn reset(&self) -> Result<()> {
        self.db.check(unsafe { (self.db.api.reset)(self.raw) })
    }

    // SQLite's SQLITE_TRANSIENT sentinel tells SQLite to copy borrowed input during binding.
    fn transient() -> Destructor {
        unsafe { std::mem::transmute::<isize, Destructor>(-1) }
    }

    pub(crate) fn integer(&self, parameter: c_int, value: i64) -> Result<()> {
        self.db.check(unsafe { (self.db.api.bind_int64)(self.raw, parameter, value) })
    }

    pub(crate) fn text(&self, parameter: c_int, value: &str) -> Result<()> {
        let len = c_int::try_from(value.len()).map_err(|_| Error::Invalid("text is too large"))?;
        self.db.check(unsafe {
            (self.db.api.bind_text)(self.raw, parameter, value.as_ptr().cast(), len, Self::transient())
        })
    }

    pub(crate) fn blob(&self, parameter: c_int, value: &[u8]) -> Result<()> {
        let len = c_int::try_from(value.len()).map_err(|_| Error::Invalid("blob is too large"))?;
        self.db.check(unsafe {
            (self.db.api.bind_blob)(self.raw, parameter, value.as_ptr().cast(), len, Self::transient())
        })
    }

    pub(crate) fn step(&self) -> Result<bool> {
        let rc = unsafe { (self.db.api.step)(self.raw) };
        match rc {
            ROW => Ok(true),
            DONE => Ok(false),
            _ => {
                self.db.check(rc)?;
                Err(Error::Invalid("unexpected SQLite step status"))
            }
        }
    }

    pub(crate) fn int(&self, column: c_int) -> i64 {
        unsafe { (self.db.api.column_int64)(self.raw, column) }
    }

    pub(crate) fn real(&self, column: c_int) -> f64 {
        unsafe { (self.db.api.column_double)(self.raw, column) }
    }

    pub(crate) fn string(&self, column: c_int) -> Result<String> {
        let ptr = unsafe { (self.db.api.column_text)(self.raw, column) };
        if ptr.is_null() {
            return Err(Error::Invalid("expected SQLite text"));
        }
        let len = unsafe { (self.db.api.column_bytes)(self.raw, column) } as usize;
        let bytes = unsafe { std::slice::from_raw_parts(ptr, len) };
        String::from_utf8(bytes.to_vec()).map_err(|_| Error::Invalid("invalid SQLite UTF-8 text"))
    }
}

impl Drop for Statement<'_> {
    fn drop(&mut self) {
        unsafe { (self.db.api.finalize)(self.raw) };
    }
}

fn c_string(bytes: &[u8]) -> Result<CString> {
    CString::new(bytes).map_err(|_| Error::Invalid("path or SQL contains a NUL byte"))
}

fn utf8_path(path: &Path) -> Result<CString> {
    c_string(path.to_str().ok_or(Error::Invalid("expected a UTF-8 path"))?.as_bytes())
}

struct Library(*mut c_void);

impl Library {
    fn open(path: &Path) -> Result<Self> {
        if !path.is_absolute() {
            return Err(Error::Invalid("SQLite library path must be absolute"));
        }
        let handle = platform::open(path)?;
        if handle.is_null() {
            return Err(Error::Library("could not open SQLite shared library"));
        }
        Ok(Self(handle))
    }

    fn symbol(&self, name: &'static [u8]) -> Result<*mut c_void> {
        let symbol = unsafe { platform::symbol(self.0, name.as_ptr().cast()) };
        if symbol.is_null() {
            return Err(Error::Library(std::str::from_utf8(&name[..name.len() - 1]).unwrap()));
        }
        Ok(symbol)
    }
}

impl Drop for Library {
    fn drop(&mut self) {
        unsafe { platform::close(self.0) };
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn LoadLibraryExW(name: *const u16, file: *mut c_void, flags: u32) -> *mut c_void;
        fn GetProcAddress(module: *mut c_void, name: *const c_char) -> *mut c_void;
        fn FreeLibrary(module: *mut c_void) -> c_int;
    }

    pub(super) fn open(path: &Path) -> Result<*mut c_void> {
        let mut name: Vec<_> = path.as_os_str().encode_wide().collect();
        if name.contains(&0) {
            return Err(Error::Invalid("SQLite library path contains a NUL character"));
        }
        name.push(0);
        const SEARCH_DLL_LOAD_DIR_AND_DEFAULT_DIRS: u32 = 0x0100 | 0x1000;
        Ok(unsafe { LoadLibraryExW(name.as_ptr(), null_mut(), SEARCH_DLL_LOAD_DIR_AND_DEFAULT_DIRS) })
    }

    pub(super) unsafe fn symbol(handle: *mut c_void, name: *const c_char) -> *mut c_void {
        unsafe { GetProcAddress(handle, name) }
    }

    pub(super) unsafe fn close(handle: *mut c_void) {
        unsafe { FreeLibrary(handle) };
    }
}

#[cfg(unix)]
mod platform {
    use super::*;
    use std::os::unix::ffi::OsStrExt;

    #[cfg_attr(target_os = "linux", link(name = "dl"))]
    unsafe extern "C" {
        fn dlopen(name: *const c_char, flags: c_int) -> *mut c_void;
        fn dlsym(handle: *mut c_void, name: *const c_char) -> *mut c_void;
        fn dlclose(handle: *mut c_void) -> c_int;
    }

    pub(super) fn open(path: &Path) -> Result<*mut c_void> {
        let name = c_string(path.as_os_str().as_bytes())?;
        const RTLD_NOW: c_int = 2;
        Ok(unsafe { dlopen(name.as_ptr(), RTLD_NOW) })
    }

    pub(super) unsafe fn symbol(handle: *mut c_void, name: *const c_char) -> *mut c_void {
        unsafe { dlsym(handle, name) }
    }

    pub(super) unsafe fn close(handle: *mut c_void) {
        unsafe { dlclose(handle) };
    }
}
