ObjC.import('Foundation');
ObjC.import('CoreServices');
ObjC.import('ApplicationServices');

ObjC.bindFunction('AEDeterminePermissionToAutomateTarget', [
  'int', ['void *', 'unsigned int', 'unsigned int', 'bool'],
]);

const anyEvent = 0x2a2a2a2a; // Apple Events wildcard '****'.

function automationStatus(bundleId) {
  const target = $.NSAppleEventDescriptor.descriptorWithBundleIdentifier(bundleId);
  return $.AEDeterminePermissionToAutomateTarget(target.aeDesc, anyEvent, anyEvent, false);
}

function run() {
  return JSON.stringify({
    accessibilityTrusted: $.AXIsProcessTrusted(),
    systemEvents: automationStatus('com.apple.systemevents'),
    voiceOver: automationStatus('com.apple.VoiceOver'),
  });
}
