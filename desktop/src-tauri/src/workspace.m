#import <AppKit/AppKit.h>

typedef void (*ArkResult)(void *, int);

@interface ArkSharePicker : NSObject <NSSharingServicePickerDelegate, NSSharingServiceDelegate>
@property(nonatomic, strong) NSSharingServicePicker *picker;
@property(nonatomic, strong) NSURL *directory;
@property(nonatomic) void *context;
@property(nonatomic) ArkResult finish;
@end
static ArkSharePicker *currentShare;
@implementation ArkSharePicker
- (void)complete:(int)value {
    if (!self.finish) return;
    self.finish(self.context, value);
    self.finish = NULL;
    [[NSFileManager defaultManager] removeItemAtURL:self.directory error:nil];
    currentShare = nil;
}
- (id<NSSharingServiceDelegate>)sharingServicePicker:(NSSharingServicePicker *)picker delegateForSharingService:(NSSharingService *)service { return self; }
- (void)sharingServicePicker:(NSSharingServicePicker *)picker didChooseSharingService:(NSSharingService *)service { if (!service) [self complete:0]; }
- (void)sharingService:(NSSharingService *)service didShareItems:(NSArray *)items { [self complete:1]; }
- (void)sharingService:(NSSharingService *)service didFailToShareItems:(NSArray *)items error:(NSError *)error { [self complete:-1]; }
@end

void ark_export_file(const char *name, const unsigned char *bytes, size_t length, bool share, void *context, ArkResult done) {
    NSString *filename = [NSString stringWithUTF8String:name];
    NSData *data = [NSData dataWithBytes:bytes length:length];
    dispatch_async(dispatch_get_main_queue(), ^{
        NSView *view = NSApp.keyWindow.contentView;
        if (!view) { done(context,-1); return; }
        if (!share) {
            NSSavePanel *panel = NSSavePanel.savePanel;
            panel.nameFieldStringValue = filename;
            [panel beginSheetModalForWindow:view.window completionHandler:^(NSModalResponse response) {
                if (response != NSModalResponseOK) { done(context,0); return; }
                done(context,[data writeToURL:panel.URL options:NSDataWritingAtomic error:nil] ? 1 : -1);
            }];
            return;
        }
        if (currentShare) { done(context,-1); return; }
        NSURL *directory = [[NSURL fileURLWithPath:NSTemporaryDirectory()] URLByAppendingPathComponent:NSUUID.UUID.UUIDString];
        NSURL *file = [directory URLByAppendingPathComponent:filename];
        NSFileManager *fm = NSFileManager.defaultManager;
        if (![fm createDirectoryAtURL:directory withIntermediateDirectories:YES attributes:nil error:nil] || ![data writeToURL:file atomically:YES]) { [fm removeItemAtURL:directory error:nil]; done(context,-1); return; }
        currentShare = [ArkSharePicker new];
        currentShare.context = context;
        currentShare.finish = done;
        currentShare.directory = directory;
        currentShare.picker = [[NSSharingServicePicker alloc] initWithItems:@[file]];
        currentShare.picker.delegate = currentShare;
        [currentShare.picker showRelativeToRect:NSMakeRect(NSMidX(view.bounds), NSMidY(view.bounds), 1, 1) ofView:view preferredEdge:NSRectEdgeMinY];
    });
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
    [NSApp activateIgnoringOtherApps:YES];
    [NSApp.windows.firstObject makeKeyAndOrderFront:nil];
}
@end
void ark_setup_services(void) {
    static ArkServices *provider;
    provider = [ArkServices new]; NSApp.servicesProvider = provider;
    NSRegisterServicesProvider(provider, @"T方舟");
    NSUpdateDynamicServices();
}
