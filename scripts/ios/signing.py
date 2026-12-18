"""Configure only the App target in the disposable CI checkout, leaving Pods automatic."""
import datetime
import hashlib
import os
import plistlib
import re
import sys
from pathlib import Path

work, project = map(Path, sys.argv[1:])
profile = plistlib.loads((work / 'profile.plist').read_bytes())
team = os.environ['APPLE_TEAM_ID']
bundle = 'cn.tboxos.ark'
entitlements = profile['Entitlements']
prefix = profile['ApplicationIdentifierPrefix'][0]
if (team not in profile['TeamIdentifier']
        or entitlements['application-identifier'] != f'{prefix}.{bundle}'
        or entitlements.get('get-task-allow') or 'ProvisionedDevices' in profile
        or profile.get('ProvisionsAllDevices')
        or profile['ExpirationDate'] <= datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)):
    sys.exit('请下载本团队 cn.tboxos.ark 的有效 App Store Connect 描述文件')

required = plistlib.loads((project.parent.parent / 'App/App.entitlements').read_bytes())
if 'aps-environment' in required and entitlements.get('aps-environment') != 'production':
    sys.exit('主应用 cn.tboxos.ark 描述文件缺少生产推送权限（aps-environment 必须为 production）。'
             '请在 Apple Developer 为主应用启用 Push Notifications，重新生成 App Store Connect 描述文件，'
             '并更新 GitHub 环境 ios-release 的 IOS_PROFILE_BASE64。')
if required.get('com.apple.developer.applesignin') and 'Default' not in entitlements.get('com.apple.developer.applesignin', []):
    sys.exit('主应用 cn.tboxos.ark 描述文件缺少 Sign in with Apple，请启用后重新生成并更新 IOS_PROFILE_BASE64')

required_domains = required.get('com.apple.developer.associated-domains', [])
permitted_domains = entitlements.get('com.apple.developer.associated-domains', [])
if required_domains and '*' not in permitted_domains and any(domain not in permitted_domains for domain in required_domains):
    sys.exit('描述文件缺少 Associated Domains，请在 App ID 启用后重新生成并更新 IOS_PROFILE_BASE64')

identities = (work / 'identities').read_text()
fingerprints = [hashlib.sha1(cert).hexdigest().upper() for cert in profile['DeveloperCertificates']]
valid_identities = {
    fingerprint.upper(): name
    for fingerprint, name in re.findall(r'^\s*\d+\)\s+([0-9a-fA-F]{40})\s+"([^"]+)"', identities, re.MULTILINE)
}
identity = next((fp for fp in fingerprints if valid_identities.get(fp, '').startswith('Apple Distribution:')), None)
if not identity:
    print('描述文件允许的证书 SHA-1：' + ', '.join(fingerprints), file=sys.stderr)
    if not valid_identities:
        sys.exit('P12 已导入，但钥匙串没有可用的代码签名身份。请检查证书有效期、配对私钥和签名证书信任链。')
    for fingerprint, name in valid_identities.items():
        print(f'P12 中可用于签名的证书：{fingerprint} "{name}"', file=sys.stderr)
    sys.exit('需要与描述文件指纹相同的 Apple Distribution 证书。请核对 ios-release 的 IOS_P12_BASE64 和 IOS_PROFILE_BASE64。')

settings = project.read_text()
if 'CODE_SIGN_STYLE = Automatic;' not in settings:
    sys.exit('找不到 App 的自动签名配置，请检查 Xcode 工程')
share = plistlib.loads((work / 'share.plist').read_bytes())
group = 'group.cn.tboxos.ark'
for candidate, app_id in [(profile, bundle), (share, bundle + '.share')]:
    grants = candidate['Entitlements']
    if (team not in candidate['TeamIdentifier'] or grants['application-identifier'] != f'{prefix}.{app_id}'
            or group not in grants.get('com.apple.security.application-groups', [])
            or grants.get('get-task-allow') or 'ProvisionedDevices' in candidate or candidate.get('ProvisionsAllDevices')
            or candidate['ExpirationDate'] <= datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)
            or identity not in [hashlib.sha1(c).hexdigest().upper() for c in candidate['DeveloperCertificates']]):
        sys.exit(f'请更新 {app_id} 的 App Store 描述文件，核对 App Group、团队、有效期和分发证书')
def sign_target(match):
    section = match.group()
    target = share if 'PRODUCT_BUNDLE_IDENTIFIER = cn.tboxos.ark.share;' in section else profile
    return section.replace('CODE_SIGN_STYLE = Automatic;', f'CODE_SIGN_STYLE = Manual; DEVELOPMENT_TEAM = {team}; CODE_SIGN_IDENTITY = "Apple Distribution"; PROVISIONING_PROFILE_SPECIFIER = "{target["UUID"]}";')
settings = re.sub(r'buildSettings = \{[^}]*\};', sign_target, settings)
settings = re.sub(r'MARKETING_VERSION = [^;]+;', 'MARKETING_VERSION = ' + os.environ['IOS_MARKETING_VERSION'] + ';', settings)
project.write_text(settings)
(work / 'export.plist').write_bytes(plistlib.dumps(dict(
    method='app-store-connect', destination='export', signingStyle='manual',
    teamID=team, signingCertificate=identity, provisioningProfiles={bundle: profile['UUID'], bundle+'.share': share['UUID']},
    manageAppVersionAndBuildNumber=False,
)))
