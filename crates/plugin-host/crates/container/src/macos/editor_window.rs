//! The window a plug-in editor is shown in (Audio Unit view controllers, VST3 views).
//! Main thread only.
//!
//! # How editor windows behave next to the host application
//!
//! The windows belong to the container process, an accessory application, not to the
//! host. Left alone they would behave like the windows of an unrelated application: a
//! click into the host's main window would bury them. Instead (mode `floating`, the
//! default):
//!
//! * An editor window is a titled, closable, miniaturisable window at the *floating*
//!   level, so it stays above the host's windows while the user works in the host, as a
//!   plug-in window does in a host that owns it.
//! * Floating windows of a background application would also cover every other
//!   application. So the container watches which application is frontmost: while it is
//!   the host (this process's parent), this container, or another container of the same
//!   host, the windows are shown; when any other application comes to the front they are
//!   ordered out, and they come back when the host or a container is frontmost again.
//!   That is what "hides on deactivate" does for the floating panels of a single
//!   application, extended over the host and its containers.
//! * Opening a window does not take the keyboard away from the host: the window is
//!   ordered front without activating this application. A click into it activates the
//!   container (the window becomes key, its text fields work), and [`EditorWindow::focus`]
//!   does the same on the host's request (`Plugin::focus_editor`).
//! * The windows may join a full-screen space (the host in full screen) and move to the
//!   active space when shown. They are excluded from window tabbing.
//!
//! `STPC_EDITOR_WINDOWS=normal` in the container's environment selects plain windows at
//! the normal level without the frontmost-application tracking (they then order like any
//! other application's windows; the host raises one with `focus_editor`).
//!
//! None of this has run on a Mac yet; the mode switch exists so that the behaviour can be
//! compared there. Known open points: the host yielding activation on macOS 14 and later
//! (`focus`), Stage Manager, and several displays in full screen.

use std::cell::{Cell, RefCell};
use std::ffi::c_void;
use std::ptr::NonNull;
use std::rc::Rc;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{define_class, msg_send, DefinedClass, MainThreadMarker, MainThreadOnly, Message};
use objc2_app_kit::{
    NSApplication, NSBackingStoreType, NSFloatingWindowLevel, NSRunningApplication, NSView, NSWindow,
    NSWindowCollectionBehavior, NSWindowDelegate, NSWindowStyleMask, NSWindowTabbingMode, NSWorkspace,
    NSWorkspaceDidActivateApplicationNotification,
};
use objc2_foundation::{NSNotification, NSPoint, NSRect, NSSize, NSString};

/// Content size of a new window until the owner sets one.
const INITIAL_SIZE: (f64, f64) = (480.0, 320.0);

type CloseCallback = Box<dyn FnMut()>;
type ResizeCallback = Box<dyn FnMut(f64, f64)>;

struct Shared {
    window: RefCell<Option<Retained<NSWindow>>>,
    content: RefCell<Option<Retained<NSView>>>,
    on_close: RefCell<Option<CloseCallback>>,
    on_resize: RefCell<Option<ResizeCallback>>,
    /// Bumped whenever `on_resize` is replaced, so a running callback is not put back.
    resize_generation: Cell<u64>,
    /// Closed by the user or by the owner: no callback fires any more.
    closed: Cell<bool>,
    /// The owner itself is resizing the window: do not report it back.
    quiet: Cell<bool>,
    /// Ordered out because an unrelated application is frontmost.
    hidden_by_policy: Cell<bool>,
    last_size: Cell<(f64, f64)>,
}

impl Shared {
    fn user_closed(self: &Rc<Self>) {
        if self.closed.replace(true) {
            return;
        }
        unregister(self);
        // Taken out first: the callback may drop the `EditorWindow`.
        let callback = self.on_close.borrow_mut().take();
        if let Some(mut callback) = callback {
            callback();
        }
    }

    fn resized(&self) {
        if self.closed.get() || self.quiet.get() {
            return;
        }
        let Some(size) = self.content.borrow().as_ref().map(|content| content.frame().size) else { return };
        let size = (size.width, size.height);
        if self.last_size.replace(size) == size {
            return;
        }
        // The callback may call `set_resizable` (replacing itself): take it out for the
        // call and put it back only if nothing replaced it.
        let generation = self.resize_generation.get();
        let callback = self.on_resize.borrow_mut().take();
        if let Some(mut callback) = callback {
            callback(size.0, size.1);
            if self.resize_generation.get() == generation {
                *self.on_resize.borrow_mut() = Some(callback);
            }
        }
    }
}

define_class!(
    // SAFETY: NSObject has no subclassing requirements; the class does not implement Drop.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "STPCEditorWindowDelegate"]
    #[ivars = Rc<Shared>]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl NSWindowDelegate for Delegate {
        #[unsafe(method(windowWillClose:))]
        fn window_will_close(&self, _notification: &NSNotification) {
            // The callback may drop the `EditorWindow` and with it the last reference to
            // this delegate: keep both alive until the call is over.
            let _keep = self.retain();
            let shared = self.ivars().clone();
            shared.user_closed();
        }

        #[unsafe(method(windowDidResize:))]
        fn window_did_resize(&self, _notification: &NSNotification) {
            let _keep = self.retain();
            let shared = self.ivars().clone();
            shared.resized();
        }
    }
);

impl Delegate {
    fn new(shared: Rc<Shared>, mtm: MainThreadMarker) -> Retained<Delegate> {
        let this = Delegate::alloc(mtm).set_ivars(shared);
        // SAFETY: plain NSObject initialisation.
        unsafe { msg_send![super(this), init] }
    }
}

// ---- frontmost-application policy ---------------------------------------------------------

#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    Floating,
    Normal,
}

thread_local! {
    static MODE: Mode = match std::env::var("STPC_EDITOR_WINDOWS").as_deref() {
        Ok("normal") => Mode::Normal,
        _ => Mode::Floating,
    };
    /// Open editor windows of this process.
    static WINDOWS: RefCell<Vec<Rc<Shared>>> = const { RefCell::new(Vec::new()) };
    static TRACKING: Cell<bool> = const { Cell::new(false) };
    /// Where the next window goes (each one is offset from the previous).
    static CASCADE: Cell<Option<NSPoint>> = const { Cell::new(None) };
}

fn unregister(shared: &Rc<Shared>) {
    WINDOWS.with(|windows| windows.borrow_mut().retain(|entry| !Rc::ptr_eq(entry, shared)));
}

/// Whether the frontmost application is the host, this container or a sibling container.
fn frontmost_is_ours() -> bool {
    let Some(front) = NSWorkspace::sharedWorkspace().frontmostApplication() else {
        return true;
    };
    let pid = front.processIdentifier();
    // SAFETY: getppid has no preconditions.
    let host = unsafe { libc::getppid() };
    if pid == std::process::id() as libc::pid_t || pid == host || host <= 1 {
        return true;
    }
    // Another container of the same host runs the same executable.
    let path = |app: &NSRunningApplication| app.executableURL().and_then(|url| url.path()).map(|p| p.to_string());
    match (path(&front), path(&NSRunningApplication::currentApplication())) {
        (Some(theirs), Some(ours)) => theirs == ours,
        _ => false,
    }
}

fn apply_policy() {
    let ours = frontmost_is_ours();
    let windows: Vec<Rc<Shared>> = WINDOWS.with(|windows| windows.borrow().clone());
    for shared in windows {
        if shared.closed.get() {
            continue;
        }
        let Some(window) = shared.window.borrow().clone() else { continue };
        if ours {
            if shared.hidden_by_policy.replace(false) {
                window.orderFrontRegardless();
            }
        } else if window.isVisible() && !window.isMiniaturized() {
            shared.hidden_by_policy.set(true);
            window.orderOut(None);
        }
    }
}

/// Starts watching which application is frontmost (once per process).
fn start_tracking() {
    if TRACKING.replace(true) {
        return;
    }
    let block = RcBlock::new(|_notification: NonNull<NSNotification>| apply_policy());
    let center = NSWorkspace::sharedWorkspace().notificationCenter();
    // SAFETY: a nil queue delivers on the posting thread, which for workspace
    // notifications is the main thread; the block only touches main-thread state.
    let token = unsafe {
        center.addObserverForName_object_queue_usingBlock(
            Some(NSWorkspaceDidActivateApplicationNotification),
            None,
            None,
            &block,
        )
    };
    // Observed for the life of the process.
    std::mem::forget(token);
}

// ---- the window ---------------------------------------------------------------------------

/// A window for one plug-in editor. Created, used and dropped on the main thread.
///
/// The owner embeds its view into [`EditorWindow::content_view`] (a plain `NSView` that
/// always fills the window's content area) and removes it again before closing.
/// Dropping the value closes the window.
pub struct EditorWindow {
    window: Retained<NSWindow>,
    content: Retained<NSView>,
    _delegate: Retained<Delegate>,
    shared: Rc<Shared>,
}

impl EditorWindow {
    /// Creates and shows a window titled `title`. `on_close` is called once if the *user*
    /// closes the window (not by [`EditorWindow::close`] or a drop); it runs on the main
    /// thread from inside the window's close handling, so it should only record the fact
    /// (set a flag, notify the host) and leave tearing the editor down to a later call.
    pub fn open(title: &str, on_close: Box<dyn FnMut()>) -> Result<EditorWindow, String> {
        let mtm = MainThreadMarker::new().ok_or("editor windows can only be opened on the main thread")?;
        let mode = MODE.with(|mode| *mode);
        let rect = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(INITIAL_SIZE.0, INITIAL_SIZE.1));
        let style = NSWindowStyleMask::Titled | NSWindowStyleMask::Closable | NSWindowStyleMask::Miniaturizable;
        // SAFETY: a plain window; `releasedWhenClosed` is switched off right below, so the
        // window lives exactly as long as it is retained here.
        let window = unsafe {
            let window = NSWindow::initWithContentRect_styleMask_backing_defer(
                mtm.alloc(),
                rect,
                style,
                NSBackingStoreType::Buffered,
                false,
            );
            window.setReleasedWhenClosed(false);
            window
        };
        window.setTitle(&NSString::from_str(title));
        window.setTabbingMode(NSWindowTabbingMode::Disallowed);
        window.setRestorable(false);
        let content = NSView::initWithFrame(mtm.alloc(), rect);
        window.setContentView(Some(&content));

        let shared = Rc::new(Shared {
            window: RefCell::new(Some(window.clone())),
            content: RefCell::new(Some(content.clone())),
            on_close: RefCell::new(Some(on_close)),
            on_resize: RefCell::new(None),
            resize_generation: Cell::new(0),
            closed: Cell::new(false),
            quiet: Cell::new(false),
            hidden_by_policy: Cell::new(false),
            last_size: Cell::new(INITIAL_SIZE),
        });
        let delegate = Delegate::new(shared.clone(), mtm);
        window.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));

        window.center();
        let top_left = CASCADE.with(|cascade| {
            let next = window.cascadeTopLeftFromPoint(cascade.get().unwrap_or(NSPoint::new(0.0, 0.0)));
            cascade.set(Some(next));
            next
        });
        let _ = top_left;

        WINDOWS.with(|windows| windows.borrow_mut().push(shared.clone()));
        let mut behavior = NSWindowCollectionBehavior::FullScreenAuxiliary;
        let mut show = true;
        if mode == Mode::Floating {
            window.setLevel(NSFloatingWindowLevel);
            window.setHidesOnDeactivate(false);
            behavior |= NSWindowCollectionBehavior::MoveToActiveSpace;
            start_tracking();
            show = frontmost_is_ours();
        }
        window.setCollectionBehavior(behavior);
        if show {
            // Visible without activating this application: the host keeps the keyboard.
            window.orderFrontRegardless();
        } else {
            shared.hidden_by_policy.set(true);
        }
        Ok(EditorWindow { window, content, _delegate: delegate, shared })
    }

    /// The `NSView*` to embed the editor's view into. It fills the window's content area
    /// and is resized with the window. Valid until the `EditorWindow` is dropped.
    pub fn content_view(&self) -> *mut c_void {
        Retained::as_ptr(&self.content) as *mut c_void
    }

    /// Resizes the window so that its content area is `width` x `height` points; the top
    /// left corner stays where it is. Does not call the resize callback.
    pub fn set_content_size(&self, width: f64, height: f64) {
        if self.shared.closed.get() || !width.is_finite() || !height.is_finite() {
            return;
        }
        let (width, height) = (width.clamp(1.0, 16384.0).round(), height.clamp(1.0, 16384.0).round());
        let frame = self.window.frame();
        let wanted = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(width, height));
        let mut next = self.window.frameRectForContentRect(wanted);
        next.origin.x = frame.origin.x;
        next.origin.y = frame.origin.y + frame.size.height - next.size.height;
        let was_quiet = self.shared.quiet.replace(true);
        self.window.setFrame_display(next, true);
        self.shared.quiet.set(was_quiet);
        self.shared.last_size.set((width, height));
    }

    /// The current size of the content area in points.
    pub fn content_size(&self) -> (f64, f64) {
        let size = self.content.frame().size;
        (size.width, size.height)
    }

    /// Lets the user resize the window, or not. `on_resize` replaces the previous
    /// callback; it is called with the new content size when the *user* resizes the
    /// window (also repeatedly during a live resize).
    pub fn set_resizable(&self, resizable: bool, on_resize: Option<Box<dyn FnMut(f64, f64)>>) {
        self.shared.resize_generation.set(self.shared.resize_generation.get() + 1);
        *self.shared.on_resize.borrow_mut() = on_resize;
        if self.shared.closed.get() {
            return;
        }
        let mut style = self.window.styleMask();
        style.set(NSWindowStyleMask::Resizable, resizable);
        self.window.setStyleMask(style);
    }

    pub fn set_title(&self, title: &str) {
        self.window.setTitle(&NSString::from_str(title));
    }

    /// Brings the window to the front and gives it the keyboard: activates this
    /// (accessory) application and makes the window key. On macOS 14 and later the system
    /// honours the activation fully only if the frontmost application yields to this
    /// process; the host should do that before it asks for focus.
    pub fn focus(&self) {
        if self.shared.closed.get() {
            return;
        }
        if let Some(mtm) = MainThreadMarker::new() {
            let app = NSApplication::sharedApplication(mtm);
            #[allow(deprecated)]
            app.activateIgnoringOtherApps(true);
        }
        if self.window.isMiniaturized() {
            self.window.deminiaturize(None);
        }
        self.shared.hidden_by_policy.set(false);
        self.window.makeKeyAndOrderFront(None);
    }

    /// The system's window number (`EditorInfo::window_id`).
    pub fn window_number(&self) -> u64 {
        self.window.windowNumber().max(0) as u64
    }

    /// False once the user has closed the window.
    pub fn is_open(&self) -> bool {
        !self.shared.closed.get()
    }

    /// Closes the window without calling `on_close`.
    pub fn close(self) {
        drop(self);
    }

    fn shut(&self) {
        let was_open = !self.shared.closed.replace(true);
        unregister(&self.shared);
        self.window.setDelegate(None);
        if was_open {
            self.window.orderOut(None);
            self.window.close();
        }
        // Break the reference cycle through the shared state and release the callbacks.
        self.shared.window.borrow_mut().take();
        self.shared.content.borrow_mut().take();
        self.shared.on_close.borrow_mut().take();
        self.shared.resize_generation.set(self.shared.resize_generation.get() + 1);
        self.shared.on_resize.borrow_mut().take();
    }
}

impl Drop for EditorWindow {
    fn drop(&mut self) {
        self.shut();
    }
}

// ---- pictures and mouse input made inside this process -------------------------------------
//
// A picture of an editor used to be taken by the host with the system's screen capture, which
// needs the Screen Recording permission (and loses it whenever the host's signature changes).
// Nothing here looks at another application: the views draw themselves into a bitmap, or the
// window server hands this process the picture of its own window, which it may always have.

/// A PNG of an editor's content area.
pub struct Snapshot {
    pub png: Vec<u8>,
    pub width: u32,
    pub height: u32,
    /// "view": the views drew themselves. "window": the window server's picture.
    pub method: &'static str,
}

fn find(window_number: u64) -> Option<(Retained<NSWindow>, Retained<NSView>)> {
    WINDOWS.with(|windows| {
        windows.borrow().iter().filter(|shared| !shared.closed.get()).find_map(|shared| {
            let window = shared.window.borrow().clone()?;
            let content = shared.content.borrow().clone()?;
            (window.windowNumber().max(0) as u64 == window_number).then_some((window, content))
        })
    })
}

/// `NSBitmapImageRep*` -> PNG bytes and pixel size.
unsafe fn png_of(rep: &objc2::runtime::AnyObject) -> Option<(Vec<u8>, u32, u32)> {
    let properties = objc2_foundation::NSDictionary::<NSString, objc2::runtime::AnyObject>::new();
    // 4: NSBitmapImageFileTypePNG.
    let data: Option<Retained<objc2_foundation::NSData>> =
        msg_send![rep, representationUsingType: 4usize, properties: &*properties];
    let (wide, high): (isize, isize) = (msg_send![rep, pixelsWide], msg_send![rep, pixelsHigh]);
    let data = data?;
    (data.len() > 8 && wide > 0 && high > 0).then(|| (data.to_vec(), wide as u32, high as u32))
}

/// Whether every sampled pixel of the bitmap has the same value (nothing was drawn).
unsafe fn uniform(rep: &objc2::runtime::AnyObject) -> bool {
    let data: *mut u8 = msg_send![rep, bitmapData];
    let (wide, high, row, bits): (isize, isize, isize, isize) =
        (msg_send![rep, pixelsWide], msg_send![rep, pixelsHigh], msg_send![rep, bytesPerRow], msg_send![rep, bitsPerPixel]);
    let pixel = (bits / 8) as usize;
    if data.is_null() || wide < 1 || high < 1 || row < 1 || pixel < 1 || pixel > 16 {
        return false;
    }
    let first = std::slice::from_raw_parts(data, pixel);
    // A grid of samples is enough: an editor that drew anything is not one flat colour.
    let (step_x, step_y) = ((wide as usize / 97).max(1), (high as usize / 61).max(1));
    for y in (0..high as usize).step_by(step_y) {
        for x in (0..wide as usize).step_by(step_x) {
            let at = std::slice::from_raw_parts(data.add(y * row as usize + x * pixel), pixel);
            if at != first {
                return false;
            }
        }
    }
    true
}

/// The views draw themselves into a bitmap (AppKit's display caching). Works for editors that
/// draw with Core Graphics; one that renders with the GPU leaves the bitmap flat.
fn snapshot_views(content: &NSView) -> Result<Snapshot, String> {
    let bounds = content.bounds();
    // SAFETY: main thread; the bitmap belongs to this call.
    unsafe {
        let rep: Option<Retained<objc2::runtime::AnyObject>> = msg_send![content, bitmapImageRepForCachingDisplayInRect: bounds];
        let rep = rep.ok_or("the editor's views gave no bitmap to draw into")?;
        let _: () = msg_send![content, cacheDisplayInRect: bounds, toBitmapImageRep: &*rep];
        if uniform(&rep) {
            return Err("the editor's views drew nothing into the bitmap (it renders with the GPU)".to_string());
        }
        let (png, width, height) = png_of(&rep).ok_or("the editor's picture could not be encoded")?;
        Ok(Snapshot { png, width, height, method: "view" })
    }
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGImageCreateWithImageInRect(image: *mut c_void, rect: NSRect) -> *mut c_void;
    fn CGImageRelease(image: *mut c_void);
    fn CGImageGetWidth(image: *mut c_void) -> usize;
    fn CGImageGetHeight(image: *mut c_void) -> usize;
}

/// The window server's picture of this process's own window, cut down to the content area.
/// Covers editors that render with the GPU. The window has to be on screen.
fn snapshot_window(window: &NSWindow, content: &NSView) -> Result<Snapshot, String> {
    type WindowImage = unsafe extern "C" fn(NSRect, u32, u32, u32) -> *mut c_void;
    // Looked up at run time: newer systems mark the function as obsolete, and a missing
    // symbol must not keep the container from starting.
    // SAFETY: dlsym with a constant name.
    let symbol = unsafe { libc::dlsym(libc::RTLD_DEFAULT, c"CGWindowListCreateImage".as_ptr()) };
    if symbol.is_null() {
        return Err("this system has no window picture function for this process".to_string());
    }
    if !window.isVisible() {
        return Err("the editor window is not on screen (another application is in front)".to_string());
    }
    // SAFETY: the symbol has this signature on every system that has it; main thread.
    unsafe {
        let create: WindowImage = std::mem::transmute(symbol);
        let null = NSRect::new(NSPoint::new(f64::INFINITY, f64::INFINITY), NSSize::new(0.0, 0.0));
        // 8: only this window. 1 | 8: its frame without the shadow, at the display's resolution.
        let image = create(null, 8, window.windowNumber().max(0) as u32, 1 | 8);
        if image.is_null() {
            return Err("the window server gave no picture of the editor window".to_string());
        }
        let (wide, high) = (CGImageGetWidth(image) as f64, CGImageGetHeight(image) as f64);
        let frame = window.frame();
        let inside = content.convertRect_toView(content.bounds(), None);
        let (sx, sy) = (wide / frame.size.width.max(1.0), high / frame.size.height.max(1.0));
        // Image rows run from the top, window coordinates from the bottom.
        let cut = NSRect::new(
            NSPoint::new((inside.origin.x * sx).round(), ((frame.size.height - inside.origin.y - inside.size.height) * sy).round()),
            NSSize::new((inside.size.width * sx).round(), (inside.size.height * sy).round()),
        );
        let cropped = CGImageCreateWithImageInRect(image, cut);
        CGImageRelease(image);
        if cropped.is_null() {
            return Err("the editor's picture could not be cut out of its window".to_string());
        }
        let class = objc2::runtime::AnyClass::get(c"NSBitmapImageRep").ok_or("no bitmap class")?;
        let allocated: objc2::rc::Allocated<objc2::runtime::AnyObject> = msg_send![class, alloc];
        let rep: Option<Retained<objc2::runtime::AnyObject>> = msg_send![allocated, initWithCGImage: cropped];
        CGImageRelease(cropped);
        let rep = rep.ok_or("the editor's picture could not be read")?;
        if uniform(&rep) {
            return Err("the window server's picture of the editor is blank".to_string());
        }
        let (png, width, height) = png_of(&rep).ok_or("the editor's picture could not be encoded")?;
        Ok(Snapshot { png, width, height, method: "window" })
    }
}

/// A picture of the editor window with this number (`EditorWindow::window_number`).
/// `mode` 1: the views draw themselves; 2: the window server's picture; anything else: the
/// first, then the second if the first came out blank.
pub fn snapshot(window_number: u64, mode: u32) -> Result<Snapshot, String> {
    MainThreadMarker::new().ok_or("editor pictures are made on the main thread")?;
    let (window, content) = find(window_number).ok_or("the editor window is not open")?;
    let size = content.bounds().size;
    if size.width < 1.0 || size.height < 1.0 {
        return Err("the editor has no size yet".to_string());
    }
    match mode {
        1 => snapshot_views(&content),
        2 => snapshot_window(&window, &content),
        _ => snapshot_views(&content).or_else(|views| snapshot_window(&window, &content).map_err(|server| format!("{views}; {server}"))),
    }
}

/// Mouse input for the editor window with this number. `points` are in the pixels of its
/// snapshot (origin top left): one point is a click (`count` 2: a double click), several are
/// a drag from the first through the others. The events are queued for this application as
/// if they came from the mouse, so controls that track the mouse in their own loop get the
/// rest of the gesture from the queue.
pub fn mouse(window_number: u64, points: &[(f64, f64)], count: u32) -> Result<(), String> {
    use objc2_app_kit::{NSEvent, NSEventModifierFlags, NSEventType};
    let mtm = MainThreadMarker::new().ok_or("editor input is sent on the main thread")?;
    let (window, content) = find(window_number).ok_or("the editor window is not open")?;
    let (first, last) = (*points.first().ok_or("no point")?, *points.last().ok_or("no point")?);
    let bounds = content.bounds();
    let scale = window.backingScaleFactor().max(1.0);
    for &(x, y) in points {
        if x < 0.0 || y < 0.0 || x / scale > bounds.size.width || y / scale > bounds.size.height {
            return Err(format!(
                "the point {x:.0}, {y:.0} is outside the editor's picture ({:.0} x {:.0} pixels)",
                bounds.size.width * scale,
                bounds.size.height * scale
            ));
        }
    }
    let in_window = |(x, y): (f64, f64)| content.convertPoint_toView(NSPoint::new(x / scale, bounds.size.height - y / scale), None);
    let number = window.windowNumber();
    let app = NSApplication::sharedApplication(mtm);
    let post = |kind: NSEventType, at: (f64, f64), clicks: isize, pressure: f32| {
        let time = objc2_foundation::NSProcessInfo::processInfo().systemUptime();
        let event = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
            kind,
            in_window(at),
            NSEventModifierFlags::empty(),
            time,
            number,
            None,
            0,
            clicks,
            pressure,
        );
        if let Some(event) = event {
            app.postEvent_atStart(&event, false);
        }
    };
    post(NSEventType::MouseMoved, first, 0, 0.0);
    if points.len() == 1 {
        for click in 1..=count.max(1) as isize {
            post(NSEventType::LeftMouseDown, first, click, 1.0);
            post(NSEventType::LeftMouseUp, first, click, 0.0);
        }
        return Ok(());
    }
    post(NSEventType::LeftMouseDown, first, 1, 1.0);
    for pair in points.windows(2) {
        // Intermediate steps: many controls ignore a single large jump.
        for step in 1..=8 {
            let t = step as f64 / 8.0;
            post(NSEventType::LeftMouseDragged, (pair[0].0 + (pair[1].0 - pair[0].0) * t, pair[0].1 + (pair[1].1 - pair[0].1) * t), 1, 1.0);
        }
    }
    post(NSEventType::LeftMouseUp, last, 1, 0.0);
    Ok(())
}
