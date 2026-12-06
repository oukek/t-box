#import <Foundation/Foundation.h>
#import <UserNotifications/UserNotifications.h>

// The center holds its delegate weakly. Keep it alive while the host runs.
@interface ArkNotificationPresenter : NSObject <UNUserNotificationCenterDelegate>
@end
@implementation ArkNotificationPresenter
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
       willPresentNotification:(UNNotification *)notification
         withCompletionHandler:(void (^)(UNNotificationPresentationOptions))completion {
    if (@available(macOS 11.0, *)) {
        completion(UNNotificationPresentationOptionBanner | UNNotificationPresentationOptionList);
    } else {
        completion(UNNotificationPresentationOptionAlert);
    }
}
- (void)userNotificationCenter:(UNUserNotificationCenter *)center didReceiveNotificationResponse:(UNNotificationResponse *)response withCompletionHandler:(void (^)(void))completion {
    NSString *route = response.notification.request.content.userInfo[@"arkRoute"];
    if (route.length && [response.actionIdentifier isEqualToString:UNNotificationDefaultActionIdentifier]) {
        [[NSUserDefaults standardUserDefaults] setObject:route forKey:@"arkPendingNotification"];
    }
    completion();
}
@end

typedef void (*ArkResult)(void *, int);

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
