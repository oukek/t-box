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
@end

void ark_post_notification(const char *identifier, const char *title, const char *body) {
    @autoreleasepool {
        NSString *requestID = [NSString stringWithUTF8String:identifier];
        UNMutableNotificationContent *content = [[UNMutableNotificationContent alloc] init];
        content.title = [NSString stringWithUTF8String:title];
        content.body = [NSString stringWithUTF8String:body];
        UNNotificationRequest *request = [UNNotificationRequest requestWithIdentifier:requestID
                                                                               content:content trigger:nil];
        dispatch_async(dispatch_get_main_queue(), ^{
            UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
            static ArkNotificationPresenter *presenter;
            if (!presenter) {
                presenter = [[ArkNotificationPresenter alloc] init];
                center.delegate = presenter;
            }
            // macOS remembers the user's decision and controls delivery and Focus.
            [center requestAuthorizationWithOptions:UNAuthorizationOptionAlert
                                  completionHandler:^(BOOL granted, NSError *error) {
                if (granted && !error) {
                    [center addNotificationRequest:request withCompletionHandler:^(NSError *failure) {
                        if (failure) NSLog(@"TBox notification delivery failed: %ld", (long)failure.code);
                    }];
                }
            }];
        });
    }
}
