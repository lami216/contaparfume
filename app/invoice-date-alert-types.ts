export type DateAlert = {
  id: string;
  actor: string;
  reference: string;
  operation: string;
  recordedAt: string;
  originalRecordedAt: string | null;
  before: string | null;
  after: string;
};
export type DateAlerts = { rows: DateAlert[]; total: number };
