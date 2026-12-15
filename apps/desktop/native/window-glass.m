#import <AppKit/AppKit.h>
#include <stdbool.h>
#include <string.h>

// The small, stable Node-API ABI used here keeps the build independent of
// Node/Electron header downloads. The host executable resolves these symbols.
typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_callback_info__ *napi_callback_info;
typedef napi_value (*napi_callback)(napi_env, napi_callback_info);
extern int napi_get_cb_info(napi_env, napi_callback_info, size_t *, napi_value *, napi_value *, void **);
extern int napi_get_buffer_info(napi_env, napi_value, void **, size_t *);
extern int napi_get_boolean(napi_env, bool, napi_value *);
extern int napi_create_function(napi_env, const char *, size_t, napi_callback, void *, napi_value *);
extern int napi_set_named_property(napi_env, napi_value, const char *, napi_value);

@interface KesherGlassStrip : NSView
@end

@implementation KesherGlassStrip
- (NSView *)hitTest:(NSPoint)point {
    return nil;
}
@end

static bool installGlass(NSView *handle) {
    if (![NSThread isMainThread]) return false;
    Class glassClass = NSClassFromString(@"NSGlassEffectView");
    NSView *content = handle.window.contentView;
    if (!glassClass || !content) return false;

    // Cover the 48 px app bar up to the desktop zoom limit of 2. The
    // renderer masks the part below the bar with an opaque background.
    NSRect frame = content.bounds;
    frame.size.height = MIN(96, NSHeight(content.bounds));
    if (!content.isFlipped) frame.origin.y = NSMaxY(content.bounds) - NSHeight(frame);
    KesherGlassStrip *strip = [[KesherGlassStrip alloc] initWithFrame:frame];
    strip.autoresizingMask = NSViewWidthSizable |
        (content.isFlipped ? NSViewMaxYMargin : NSViewMinYMargin);
    NSView *glass = [[glassClass alloc] initWithFrame:strip.bounds];
    if (!glass) return false;
    glass.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    [strip addSubview:glass];
    [content addSubview:strip positioned:NSWindowBelow relativeTo:nil];
    return true;
}

static napi_value attach(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value handle;
    napi_value result;
    void *bytes;
    size_t length;
    bool attached = false;
    if (!napi_get_cb_info(env, info, &argc, &handle, NULL, NULL) && argc == 1 &&
        !napi_get_buffer_info(env, handle, &bytes, &length) && length == sizeof(void *)) {
        void *address;
        memcpy(&address, bytes, sizeof(address));
        attached = installGlass((__bridge NSView *)address);
    }
    return napi_get_boolean(env, attached, &result) ? NULL : result;
}

__attribute__((visibility("default")))
napi_value napi_register_module_v1(napi_env env, napi_value exports) {
    napi_value fn;
    if (napi_create_function(env, "attach", 6, attach, NULL, &fn) ||
        napi_set_named_property(env, exports, "attach", fn)) return NULL;
    return exports;
}
