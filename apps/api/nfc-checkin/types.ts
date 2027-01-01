export type TrialPrinter = { gymId: string; printerId: string };
export type TrialEvent = 'start' | 'unknown' | 'unsent' |
  { hvJobId: string; hvAt: number; queriedAt: number; errors: boolean; remaining: number };
export type TrialReporter = {
  (jobId: string, event: TrialEvent): Promise<void>;
  memberKey(jobId: string): 'member-a' | 'member-b' | undefined;
};
