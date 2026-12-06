export const DIAGNOSTIC_QUEUE = 'diagnostic';
export const DIAGNOSTIC_JOB_NAME = 'diagnostic.run';
export const DIAGNOSTIC_EVENT_CHANNEL_PREFIX = 'proxipilot:job-events:';

export const DEFAULT_JOB_OPTIONS = {
  attempts: 3,
  backoff: {
    type: 'exponential' as const,
    delay: 500,
  },
  removeOnComplete: 100,
  removeOnFail: 100,
};
