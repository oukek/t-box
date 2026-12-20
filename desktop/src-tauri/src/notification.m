#import <AppKit/AppKit.h>
#import <objc/runtime.h>
#import <UserNotifications/UserNotifications.h>

extern void ark_show_workspace(void);

// The center holds its delegate weakly. Keep it alive while the host runs.
@interface ArkNotificationPresenter : NSObject <UNUserNotificationCenterDelegate>
@end
@implementation ArkNotificationPresenter
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
       willPresentNotification:(UNNotification *)notification
         withCompletionHandler:(void (^)(UNNotificationPresentationOptions))completion {
    if ([notification.request.trigger isKindOfClass:UNPushNotificationTrigger.class] && NSApp.isActive) {
        completion(0);
        return;
    }
    completion(UNNotificationPresentationOptionBanner | UNNotificationPresentationOptionList);
}
- (void)userNotificationCenter:(UNUserNotificationCenter *)center didReceiveNotificationResponse:(UNNotificationResponse *)response withCompletionHandler:(void (^)(void))completion {
    UNNotificationRequest *request = response.notification.request;
    if ([request.trigger isKindOfClass:UNPushNotificationTrigger.class]) {
        NSString *identifier = request.content.userInfo[@"arkInbox"];
        if ([identifier isKindOfClass:NSString.class] && [[NSUUID alloc] initWithUUIDString:identifier] &&
            [response.actionIdentifier isEqualToString:UNNotificationDefaultActionIdentifier]) {
            [NSUserDefaults.standardUserDefaults setObject:identifier forKey:@"arkPushClick"];
            ark_show_workspace();
        }
        completion();
        return;
    }
    NSString *route = request.content.userInfo[@"arkRoute"];
    if (route.length && [response.actionIdentifier isEqualToString:UNNotificationDefaultActionIdentifier]) {
        [[NSUserDefaults standardUserDefaults] setObject:route forKey:@"arkPendingNotification"];
        ark_show_workspace();
    }
    completion();
}
@end

typedef void (*ArkResult)(void *, int);
typedef void (*ArkReminderIds)(void *, const char *);

void ark_pending_reminder_ids(void *context, ArkReminderIds finish) {
    [UNUserNotificationCenter.currentNotificationCenter getPendingNotificationRequestsWithCompletionHandler:^(NSArray<UNNotificationRequest *> *requests) {
        NSMutableArray<NSNumber *> *ids = [NSMutableArray array];
        NSString *prefix = @"reminder-";
        for (UNNotificationRequest *request in requests) {
            if (![request.identifier hasPrefix:prefix]) continue;
            NSString *suffix = [request.identifier substringFromIndex:prefix.length];
            unsigned long long value = strtoull(suffix.UTF8String, NULL, 10);
            if (value >= 1900000000 && value < 2000000000 && [suffix isEqualToString:[NSString stringWithFormat:@"%llu", value]]) {
                [ids addObject:@(value)];
            }
        }
        NSData *json = [NSJSONSerialization dataWithJSONObject:ids options:0 error:NULL];
        finish(context, [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding].UTF8String);
    }];
}

void ark_notification_permission(_Bool request, void *context, ArkResult finish) {
    if (!NSBundle.mainBundle.bundleIdentifier) { finish(context,-1); return; }
    UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
    [center getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
        switch (settings.authorizationStatus) {
            case UNAuthorizationStatusNotDetermined:
                if (!request) { finish(context, 0); return; }
                [center requestAuthorizationWithOptions:UNAuthorizationOptionAlert
                                     completionHandler:^(BOOL granted, NSError *error) {
                    finish(context, error ? -1 : (granted ? 1 : 2));
                }];
                return;
            case UNAuthorizationStatusAuthorized:
            case UNAuthorizationStatusProvisional:
                finish(context, 1); return;
            default:
                finish(context, 2);
        }
    }];
}

void ark_setup_notification(void) {
    if (!NSBundle.mainBundle.bundleIdentifier) return;
    static ArkNotificationPresenter *presenter;
    if (!presenter) presenter = [ArkNotificationPresenter new];
    UNUserNotificationCenter.currentNotificationCenter.delegate = presenter;
}
char *ark_take_notification(void) {
    NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
    NSString *route = [defaults stringForKey:@"arkPendingNotification"];
    if (!route) return NULL;
    [defaults removeObjectForKey:@"arkPendingNotification"];
    return strdup(route.UTF8String);
}
void ark_free_string(char *value) { free(value); }

void ark_post_notification(const char *identifier, const char *title, const char *body, double at, const char *route, void *context, ArkResult finish) {
    @autoreleasepool {
        NSString *requestID = [NSString stringWithUTF8String:identifier];
        UNMutableNotificationContent *content = [[UNMutableNotificationContent alloc] init];
        content.title = [NSString stringWithUTF8String:title];
        content.body = [NSString stringWithUTF8String:body];
        NSString *target = [NSString stringWithUTF8String:route];
        if (target.length) content.userInfo = @{@"arkRoute":target};
        UNNotificationTrigger *trigger = at > 0 ? [UNTimeIntervalNotificationTrigger triggerWithTimeInterval:MAX(1, at - NSDate.date.timeIntervalSince1970) repeats:NO] : nil;
        UNNotificationRequest *request = [UNNotificationRequest requestWithIdentifier:requestID
                                                                               content:content trigger:trigger];
        dispatch_async(dispatch_get_main_queue(), ^{
            UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
            [center addNotificationRequest:request withCompletionHandler:^(NSError *error) {
                finish(context, error ? -1 : 1);
            }];
        });
    }
}

void ark_cancel_notification(const char *id) {
    NSString *key = [NSString stringWithUTF8String:id];
    [[UNUserNotificationCenter currentNotificationCenter] removePendingNotificationRequestsWithIdentifiers:@[key]];
}

// Tauri owns the application delegate. Add only the optional callbacks it lacks.
static NSString *arkPushToken;
static void ark_registered(__unused id self, __unused SEL cmd, __unused NSApplication *app, NSData *data) {
    NSMutableString *value = [NSMutableString string];
    const unsigned char *bytes = data.bytes;
    for (NSUInteger i = 0; i < data.length; i++) [value appendFormat:@"%02x", bytes[i]];
    @synchronized(ArkNotificationPresenter.class) { arkPushToken = [value copy]; }
}
static void ark_failed(__unused id self, __unused SEL cmd, __unused NSApplication *app, __unused NSError *error) {
    @synchronized(ArkNotificationPresenter.class) { arkPushToken = nil; }
}
char *ark_push_state(_Bool start, _Bool take) {
    if (start) dispatch_async(dispatch_get_main_queue(), ^{
        Class delegate = [NSApp.delegate class];
        if (!delegate) return;
        SEL success = @selector(application:didRegisterForRemoteNotificationsWithDeviceToken:);
        SEL failure = @selector(application:didFailToRegisterForRemoteNotificationsWithError:);
        class_addMethod(delegate, success, (IMP)ark_registered, "v@:@@");
        class_addMethod(delegate, failure, (IMP)ark_failed, "v@:@@");
        if (class_getMethodImplementation(delegate, success) == (IMP)ark_registered) {
            if (@available(macOS 10.14, *)) [NSApp registerForRemoteNotifications];
        }
    });
    @synchronized(ArkNotificationPresenter.class) {
        if (!take) return arkPushToken ? strdup(arkPushToken.UTF8String) : NULL;
        NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
        NSString *click = [defaults stringForKey:@"arkPushClick"];
        if (!click) return NULL;
        [defaults removeObjectForKey:@"arkPushClick"];
        return strdup(click.UTF8String);
    }
}
