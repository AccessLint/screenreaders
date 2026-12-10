import { announcesControl, announcesControlStateChange } from './control-announcement.js';
import type { AnnouncementMatcher } from './safari-announcement.js';

export type CheckboxState = 'checked' | 'not checked' | 'mixed';

export function announcesCheckbox(name: string, state: CheckboxState): AnnouncementMatcher {
  return (sample) => announcesControl(sample, { name, role: 'checkbox', states: [state] });
}

export function announcesCheckboxStateChange(
  name: string,
  state: CheckboxState,
): AnnouncementMatcher {
  return (sample, baseline) =>
    announcesControlStateChange(sample, baseline, { name, role: 'checkbox', state });
}
