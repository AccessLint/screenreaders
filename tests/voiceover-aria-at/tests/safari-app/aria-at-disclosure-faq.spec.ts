import { afterLink, beforeLink } from '../../fixtures/aria-at/aria-at-page.js';
import {
  announcesControl,
  announcesControlStateChange,
} from '../../fixtures/aria-at/control-announcement.js';
import {
  type AnnouncementMatcher,
  safariTest as test,
} from '../../fixtures/aria-at/safari-announcement.js';

const firstQuestion =
  "What do I do if I have a permit for an assigned lot, but can't find a space there?";
const fourthQuestion = 'Do all parking facilities have the same enforcement rules?';

type DisclosureState = 'expanded' | 'collapsed';

function announcesDisclosure(name: string, state: DisclosureState): AnnouncementMatcher {
  return (sample) => announcesControl(sample, { name, role: 'button', states: [state] });
}

function announcesDisclosureStateChange(name: string, state: DisclosureState): AnnouncementMatcher {
  return (sample, baseline) =>
    announcesControlStateChange(sample, baseline, { name, role: 'button', state });
}

test.use({ ariaAtPlan: 'disclosure-faq', safariWindowTitle: 'Example Disclosure (Show/Hide)' });
test.skip(process.env.ACCESSLINT_SAFARI_LIVE !== '1', 'Requires a dedicated graphical Mac.');

test('navForwardsToCollapsedDisclosureButton — Tab announces the collapsed button', async ({
  safari,
}) => {
  await safari.context(async ({ tabTo, press }) => {
    await tabTo(beforeLink);
    await press('Tab', announcesDisclosure(firstQuestion, 'collapsed'));
  });
});

test('navBackToCollapsedDisclosureButton — Shift+Tab announces the collapsed button', async ({
  safari,
}) => {
  await safari.context(async ({ tabTo, press }) => {
    await tabTo(afterLink);
    await press('Shift+Tab', announcesDisclosure(fourthQuestion, 'collapsed'));
  });
});

test('navForwardsToExpandedDisclosureButton — Tab announces the expanded button', async ({
  safari,
}) => {
  await safari.context(async ({ tabTo, press }) => {
    await tabTo(firstQuestion);
    await press('VO+Space');
    await tabTo(beforeLink, 'Shift+Tab');
    await press('Tab', announcesDisclosure(firstQuestion, 'expanded'));
  });
});

test('navBackToExpandedDisclosureButton — Shift+Tab announces the expanded button', async ({
  safari,
}) => {
  await safari.context(async ({ tabTo, press }) => {
    await tabTo(fourthQuestion);
    await press('VO+Space');
    await tabTo(afterLink);
    await press('Shift+Tab', announcesDisclosure(fourthQuestion, 'expanded'));
  });
});

test('operateCollapsedDisclosureButton — VO+Space announces the change to expanded', async ({
  safari,
}) => {
  await safari.context(async ({ tabTo, press }) => {
    await tabTo(firstQuestion);
    await press('VO+Space', announcesDisclosureStateChange(firstQuestion, 'expanded'));
  });
});

test('operateExpandedDisclosureButton — VO+Space announces the change to collapsed', async ({
  safari,
}) => {
  await safari.context(async ({ tabTo, press }) => {
    await tabTo(firstQuestion);
    await press('VO+Space');
    await press('VO+Space', announcesDisclosureStateChange(firstQuestion, 'collapsed'));
  });
});
