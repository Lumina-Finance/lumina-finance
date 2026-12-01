import { installRecordedApi } from './api'
import { pinClock } from './clock'
import { loadRecording } from './recording'
import { installMemoryStorage } from './storage'

// The demo's entry, in place of the app's own. The clock, the browser's stores and the API are all
// replaced before the app's modules load, since some of them read the clock or the stores as they
// load. The app itself then starts as it always does
const recording = await loadRecording()
pinClock(recording.instant)
installMemoryStorage(recording.user.id)
installRecordedApi(recording)
await import('@/main')
