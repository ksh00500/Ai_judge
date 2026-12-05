import { runPublicWorker } from './evaluation/run-public-worker.js'
import { friendlyFixture } from './fixtures/friendly.js'

await runPublicWorker(friendlyFixture)
