#import <AppKit/AppKit.h>

typedef void (*ArkResult)(void *, int);

@interface ArkSharePicker : NSObject <NSSharingServicePickerDelegate, NSSharingServiceDelegate>
@property(nonatomic, strong) NSSharingServicePicker *picker;
@property(nonatomic, strong) NSURL *directory;
@property(nonatomic, copy) NSString *session;
@property(nonatomic) BOOL handedOff;
@property(nonatomic) void *context;
@property(nonatomic) ArkResult finish;
@end
static ArkSharePicker *currentShare;
static NSSavePanel *currentSave;
static NSString *currentSaveSession;
static NSMutableOrderedSet<NSString *> *cancelledExports;

static NSURL *exportRoot(void) {
    NSString *identifier = NSBundle.mainBundle.bundleIdentifier ?: @"cn.tboxos.desktop";
    return [[NSURL fileURLWithPath:NSTemporaryDirectory()] URLByAppendingPathComponent:[identifier stringByAppendingString:@".exports"] isDirectory:YES];
}

@implementation ArkSharePicker
- (void)complete:(int)value {
    if (!self.finish) return;
    ArkResult finish = self.finish;
    void *context = self.context;
    self.finish = NULL;
    [[NSFileManager defaultManager] removeItemAtURL:self.directory error:nil];
    if (currentShare == self) currentShare = nil;
    finish(context, value);
}
- (id<NSSharingServiceDelegate>)sharingServicePicker:(NSSharingServicePicker *)picker delegateForSharingService:(NSSharingService *)service { return self; }
- (void)sharingServicePicker:(NSSharingServicePicker *)picker didChooseSharingService:(NSSharingService *)service {
    if (service) self.handedOff = YES;
    else [self complete:0];
}
- (void)sharingService:(NSSharingService *)service willShareItems:(NSArray *)items { self.handedOff = YES; }
- (void)sharingService:(NSSharingService *)service didShareItems:(NSArray *)items { [self complete:1]; }
- (void)sharingService:(NSSharingService *)service didFailToShareItems:(NSArray *)items error:(NSError *)error { [self complete:-1]; }
@end

void ark_cancel_file_export(const char *session) {
    NSString *id = [NSString stringWithUTF8String:session];
    dispatch_async(dispatch_get_main_queue(), ^{
        if ([currentSaveSession isEqualToString:id]) {
            [currentSave cancel:nil];
        } else if ([currentShare.session isEqualToString:id]) {
            ArkSharePicker *picker = currentShare;
            if (picker.handedOff) return;
            picker.picker.delegate = nil;
            if (@available(macOS 13.0, *)) [picker.picker close];
            [picker complete:0];
        } else {
            if (!cancelledExports) cancelledExports = [NSMutableOrderedSet orderedSet];
            [cancelledExports addObject:id];
            if (cancelledExports.count > 32) [cancelledExports removeObjectAtIndex:0];
        }
    });
}

void ark_export_file(void *host, const char *session, const char *name, const unsigned char *bytes, size_t length, bool share, void *context, ArkResult done) {
    NSWindow *window = (__bridge NSWindow *)host;
    NSString *id = [NSString stringWithUTF8String:session];
    NSString *filename = [NSString stringWithUTF8String:name];
    NSData *data = [NSData dataWithBytes:bytes length:length];
    dispatch_async(dispatch_get_main_queue(), ^{
        if ([cancelledExports containsObject:id]) { [cancelledExports removeObject:id]; done(context,0); return; }
        NSView *view = window.contentView;
        if (!view || currentSave || currentShare) { done(context,-1); return; }
        if (!share) {
            NSSavePanel *panel = NSSavePanel.savePanel;
            currentSave = panel;
            currentSaveSession = id;
            panel.nameFieldStringValue = filename;
            [panel beginSheetModalForWindow:view.window completionHandler:^(NSModalResponse response) {
                currentSave = nil;
                currentSaveSession = nil;
                if (response != NSModalResponseOK) { done(context,0); return; }
                done(context,[data writeToURL:panel.URL options:NSDataWritingAtomic error:nil] ? 1 : -1);
            }];
            return;
        }
        NSURL *directory = [exportRoot() URLByAppendingPathComponent:id isDirectory:YES];
        NSURL *file = [directory URLByAppendingPathComponent:filename];
        NSFileManager *fm = NSFileManager.defaultManager;
        if (![fm createDirectoryAtURL:directory withIntermediateDirectories:YES attributes:@{NSFilePosixPermissions:@0700} error:nil] || ![data writeToURL:file atomically:YES]) { [fm removeItemAtURL:directory error:nil]; done(context,-1); return; }
        currentShare = [ArkSharePicker new];
        currentShare.context = context;
        currentShare.finish = done;
        currentShare.session = id;
        currentShare.directory = directory;
        currentShare.picker = [[NSSharingServicePicker alloc] initWithItems:@[file]];
        currentShare.picker.delegate = currentShare;
        [currentShare.picker showRelativeToRect:NSMakeRect(NSMidX(view.bounds), NSMidY(view.bounds), 1, 1) ofView:view preferredEdge:NSRectEdgeMinY];
    });
}

// A status item, a quick panel or a plugin window can all precede the desktop in NSApp.windows.
static __weak NSWindow *workspaceWindow;
static BOOL pendingWorkspaceOpen;
void ark_show_workspace(void) {
    dispatch_async(dispatch_get_main_queue(), ^{
        NSWindow *window = workspaceWindow;
        if (!window) { pendingWorkspaceOpen = YES; return; }
        pendingWorkspaceOpen = NO;
        [NSApp unhide:nil];
        if (window.isMiniaturized) [window deminiaturize:nil];
        [window makeKeyAndOrderFront:nil];
        [NSApp activateIgnoringOtherApps:YES];
    });
}
void ark_set_workspace_window(void *host) {
    workspaceWindow = (__bridge NSWindow *)host;
    if (pendingWorkspaceOpen) ark_show_workspace();
}

@interface ArkServices : NSObject
@end
@implementation ArkServices
- (void)receiveInArk:(NSPasteboard *)pasteboard userData:(NSString *)data error:(NSString **)error {
    NSMutableArray *files = [NSMutableArray array];
    NSUInteger total = 0;
    NSArray *urls = [pasteboard readObjectsForClasses:@[NSURL.class] options:@{NSPasteboardURLReadingFileURLsOnlyKey:@YES}];
    for (NSURL *url in urls) {
        NSNumber *size, *regular;
        [url getResourceValue:&size forKey:NSURLFileSizeKey error:nil];
        [url getResourceValue:&regular forKey:NSURLIsRegularFileKey error:nil];
        if (!regular.boolValue || !size || size.unsignedLongLongValue > 16777216-total || files.count >= 10) { *error = @"单次分享最多 10 个文件、16 MB"; return; }
        NSData *content = [NSData dataWithContentsOfURL:url options:NSDataReadingMappedIfSafe error:nil];
        if (!content || content.length > 16777216-total) { *error = @"无法读取文件"; return; }
        total += content.length;
        [files addObject:@{@"name":url.lastPathComponent, @"data":[content base64EncodedStringWithOptions:0]}];
    }
    NSString *text = files.count ? @"" : [pasteboard stringForType:NSPasteboardTypeString];
    if (text.length > 60000 || (!files.count && !text.length)) { *error = @"无法接收此内容"; return; }
    NSData *json = [NSJSONSerialization dataWithJSONObject:@{@"files":files, @"text":text ?: @""} options:0 error:nil];
    NSURL *dir = [[NSFileManager.defaultManager URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask].firstObject URLByAppendingPathComponent:@"cn.tboxos.ark/incoming"];
    [NSFileManager.defaultManager createDirectoryAtURL:dir withIntermediateDirectories:YES attributes:@{NSFilePosixPermissions:@0700} error:nil];
    if (![json writeToURL:[dir URLByAppendingPathComponent:NSUUID.UUID.UUIDString] atomically:YES]) { *error = @"暂存分享失败"; return; }
    ark_show_workspace();
}
@end
void ark_setup_services(void) {
    [[NSFileManager defaultManager] removeItemAtURL:exportRoot() error:nil];
    static ArkServices *provider;
    provider = [ArkServices new]; NSApp.servicesProvider = provider;
    NSRegisterServicesProvider(provider, @"T方舟");
    NSUpdateDynamicServices();
}

void ark_watch_memory(void (*notify)(void)) {
    static dispatch_source_t pressure;
    pressure = dispatch_source_create(DISPATCH_SOURCE_TYPE_MEMORYPRESSURE, 0,
        DISPATCH_MEMORYPRESSURE_WARN | DISPATCH_MEMORYPRESSURE_CRITICAL, dispatch_get_main_queue());
    if (pressure) {
        dispatch_source_set_event_handler(pressure, ^{ notify(); });
        dispatch_resume(pressure);
    }
}
