import { calculatorQuickPreview } from '@t-box/calculator-shell'
import { calendarQuickPreview } from '@t-box/calendar-shell'

// Imported exclusively by the desktop quick-center chunk. Installed releases
// must opt into free text before the adapter is offered.
const previews = [calculatorQuickPreview(), calendarQuickPreview()]
export function previewFor(appId: string) {
  return previews.find((preview) => preview.appId === appId)
}
