import { createTaskTracker, mayConcernTasks, type BackgroundTask } from './background-tasks.js'
import { createAnswerTracker, mayConcernAnswers } from './buried-answer.js'
import { parseRecordLine } from './guards.js'

/**
 * What the app reads from every record of a session's current process, not only from the transcript's
 * tail: the running background tasks (`background-tasks.ts`) and the buried answer
 * (`buried-answer.ts`). One tracker for both, so the transcript is read back once
 * (`transcript.ts` `readProcessRecords`) and then only its appended lines (`readAppendedLines`).
 */
export interface ProcessTracker {
  /** Folds one raw transcript line; the lines go in file order, each once. */
  seeLine(line: string): void
  /** The background tasks that still run (`TaskTracker.running`). */
  running(): BackgroundTask[]
  /** When the buried answer was written (`AnswerTracker.buriedAt`), else `undefined`. */
  buriedAnswerAt(): number | undefined
}

/** Whether a raw transcript line may matter to a `ProcessTracker`; a cheap pre-filter. */
export function mayConcernProcess(line: string): boolean {
  return mayConcernTasks(line) || mayConcernAnswers(line)
}

/** The tracker of the process that started at `since` (epoch ms, the registry's `startedAt`). */
export function createProcessTracker(since: number): ProcessTracker {
  const tasks = createTaskTracker(since)
  const answers = createAnswerTracker(since)
  return {
    seeLine(line) {
      const rec = parseRecordLine(line)
      if (rec === undefined) return
      tasks.see(rec)
      answers.see(rec)
    },
    running: () => tasks.running(),
    buriedAnswerAt: () => answers.buriedAt(),
  }
}
