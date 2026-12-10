import { afterLink, beforeLink } from '../../fixtures/aria-at/aria-at-page.js';
import {
  announcesControl,
  announcesControlStateChange,
} from '../../fixtures/aria-at/control-announcement.js';
import {
  type AnnouncementMatcher,
  safariTest as test,
} from '../../fixtures/aria-at/safari-announcement.js';

const notifications = { name: 'Notifications', role: 'switch' } as const;

function announcesSwitch(state: 'on' | 'off'): AnnouncementMatcher {
  return (sample) => announcesControl(sample, { ...notifications, states: [state] });
}

function announcesSwitchStateChange(state: 'on' | 'off'): AnnouncementMatcher {
  return (sample, baseline) =>
    announcesControlStateChange(sample, baseline, { ...notifications, state });
}

test.use({ ariaAtPlan: 'switch', safariWindowTitle: 'Switch Example' });
test.skip(process.env.ACCESSLINT_SAFARI_LIVE !== '1', 'Requires a dedicated graphical Mac.');

test('navForwardsToSwitchOffState — Tab announces that the switch is off', async ({ safari }) => {
  await safari.context(async ({ tabTo, press }) => {
    await tabTo(beforeLink);
    await press('Tab', announcesSwitch('off'));
  });
});

test('navBackToSwitchOffState — Shift+Tab announces that the switch is off', async ({ safari }) => {
  await safari.context(async ({ tabTo, press }) => {
    await tabTo(afterLink);
    await press('Shift+Tab', announcesSwitch('off'));
  });
});

test('navForwardsToSwitchOnState — Tab announces that the switch is on', async ({ safari }) => {
  await safari.context(async ({ tabTo, press }) => {
    await tabTo(notifications.name);
    await press('VO+Space');
    await tabTo(beforeLink, 'Shift+Tab');
    await press('Tab', announcesSwitch('on'));
  });
});

test('navBackToSwitchOnState — Shift+Tab announces that the switch is on', async ({ safari }) => {
  await safari.context(async ({ tabTo, press }) => {
    await tabTo(notifications.name);
    await press('VO+Space');
    await tabTo(afterLink);
    await press('Shift+Tab', announcesSwitch('on'));
  });
});

test('operateSwitchOffState — VO+Space announces the change to on', async ({ safari }) => {
  await safari.context(async ({ tabTo, press }) => {
    await tabTo(notifications.name);
    await press('VO+Space', announcesSwitchStateChange('on'));
  });
});

test('operateSwitchOnState — VO+Space announces the change to off', async ({ safari }) => {
  await safari.context(async ({ tabTo, press }) => {
    await tabTo(notifications.name);
    await press('VO+Space');
    await press('VO+Space', announcesSwitchStateChange('off'));
  });
});
