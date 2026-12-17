#import <AppKit/AppKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>

typedef void (*PickerReply)(void *, const void *, size_t);
static NSOpenPanel *activePanel;
static NSString *activeSession;
static NSMutableOrderedSet<NSString *> *cancelled;

static void configureFilter(NSOpenPanel *panel, NSString *accept) {
    if (@available(macOS 11.0, *)) {
        NSMutableArray<UTType *> *types = [NSMutableArray array];
        for (NSString *part in [accept.lowercaseString componentsSeparatedByString:@","]) {
            NSString *token = [part stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
            if (!token.length) continue;
            UTType *type = nil;
            if ([token isEqual:@"image/*"]) type = UTTypeImage;
            else if ([token isEqual:@"video/*"]) type = UTTypeMovie;
            else if ([token isEqual:@"audio/*"]) type = UTTypeAudio;
            else if ([token hasPrefix:@"."] && token.length > 1) type = [UTType typeWithFilenameExtension:[token substringFromIndex:1]];
            else if ([token containsString:@"/"] && ![token containsString:@"*"]) type = [UTType typeWithMIMEType:token];
            // Unknown filters must not make otherwise valid selections impossible.
            if (!type) return;
            if (![types containsObject:type]) [types addObject:type];
        }
        if (types.count) panel.allowedContentTypes = types;
    }
}

// The host receives length-prefixed metadata and bytes only. Never expose local paths.
static NSData *readSelection(NSArray<NSURL *> *urls, NSUInteger limit, NSUInteger maximum) {
    if (!urls.count || urls.count > limit) return nil;
    NSMutableData *result = [NSMutableData data];
    NSUInteger remaining = 100 * 1024 * 1024;
    for (NSURL *url in urls) {
        @autoreleasepool {
            NSNumber *regular, *size;
            if (![url getResourceValue:&regular forKey:NSURLIsRegularFileKey error:nil] || !regular.boolValue ||
                ![url getResourceValue:&size forKey:NSURLFileSizeKey error:nil] ||
                size.unsignedLongLongValue > MIN(remaining, maximum)) return nil;
            NSFileHandle *handle = [NSFileHandle fileHandleForReadingFromURL:url error:nil];
            if (!handle) return nil;
            NSData *bytes = [handle readDataUpToLength:MIN(remaining, maximum) + 1 error:nil];
            [handle closeAndReturnError:nil];
            if (!bytes || bytes.length != size.unsignedLongLongValue) return nil;
            remaining -= bytes.length;
            NSString *mime = nil;
            if (@available(macOS 11.0, *)) {
                mime = [UTType typeWithFilenameExtension:url.pathExtension].preferredMIMEType;
            }
            NSData *header = [NSJSONSerialization dataWithJSONObject:@{
                @"name":url.lastPathComponent, @"size":@(bytes.length), @"type":mime ?: @""
            } options:0 error:nil];
            if (!header) return nil;
            uint32_t length = CFSwapInt32HostToLittle((uint32_t)header.length);
            [result appendBytes:&length length:sizeof(length)];
            [result appendData:header];
            [result appendData:bytes];
        }
    }
    return result;
}

void ark_pick_files(void *host, const char *session, const char *filter, bool multiple, bool upload, void *context, PickerReply reply) {
    NSWindow *window = (__bridge NSWindow *)host;
    NSString *identifier = [NSString stringWithUTF8String:session];
    if ([cancelled containsObject:identifier]) {
        [cancelled removeObject:identifier];
        reply(context, NULL, 0);
        return;
    }
    if (activePanel || !window || window.attachedSheet) { reply(context, NULL, 1); return; }
    NSOpenPanel *panel = NSOpenPanel.openPanel;
    if (!panel) { reply(context, NULL, 1); return; }
    activePanel = panel;
    activeSession = identifier;
    panel.canChooseFiles = YES;
    panel.canChooseDirectories = NO;
    panel.allowsMultipleSelection = multiple;
    configureFilter(panel, [NSString stringWithUTF8String:filter]);
    [panel beginSheetModalForWindow:window completionHandler:^(NSModalResponse result) {
        activePanel = nil;
        activeSession = nil;
        if (result != NSModalResponseOK) { reply(context, NULL, 0); return; }
        NSArray *urls = panel.URLs;
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            NSData *data = readSelection(urls, multiple ? (upload ? 10 : 20) : 1, (upload ? 10 : 32) * 1024 * 1024);
            reply(context, data.bytes, data ? data.length : 2);
        });
    }];
}

void ark_cancel_pick(const char *session) {
    NSString *identifier = [NSString stringWithUTF8String:session];
    dispatch_async(dispatch_get_main_queue(), ^{
        if ([activeSession isEqual:identifier]) {
            [activePanel cancel:nil];
        } else {
            if (!cancelled) cancelled = [NSMutableOrderedSet orderedSet];
            [cancelled addObject:identifier];
            if (cancelled.count > 32) [cancelled removeObjectAtIndex:0];
        }
    });
}
